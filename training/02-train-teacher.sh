#!/usr/bin/env bash
# ============================================================
# 阶段 1：训练 Teacher 模型（transformer-big）
#
# 用法：bash 02-train-teacher.sh [GPU 数量，默认全部]
# 耗时：单卡 24GB 约 2-4 天；4 卡约 12-24 小时
# 产出：$WORKDIR/models/teacher/model.npz
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MARIAN="$WORKDIR/marian-dev/build"
DATA="$WORKDIR/data/clean"
OUT="$WORKDIR/models/teacher"
CONFIG="$WORKDIR/training/configs/teacher.yml"
mkdir -p "$OUT"

# 检测可用 GPU 数
N_GPU=$(nvidia-smi -L 2>/dev/null | wc -l || echo 0)
if [ "$N_GPU" -eq 0 ]; then
  echo '错误：未检测到 GPU，teacher 训练必须用 GPU'
  exit 1
fi
echo "==> 检测到 $N_GPU 张 GPU"

# 构造 --devices 参数
DEVICES=$(seq -s ' ' 0 $((N_GPU - 1)))
echo "==> 使用 GPU: $DEVICES"

# ------------------------------------------------------------
# 可选：反向翻译增强（sBT）
# 这是把 BLEU 从 31 提到 36 的关键，但需要额外单语数据和一次反向训练
# 先跑基础版，验证流程通了再加
# ------------------------------------------------------------
if [ "${USE_BT:-0}" = "1" ]; then
  echo '==> 启用反向翻译增强（sBT）'
  echo '  提示：需先准备目标语言单语语料并训练反向模型'
  TRAIN_SETS="--train-sets $DATA/train.clean.en $DATA/train.clean.zh \
              --train-sets $DATA/bt/bt.en $DATA/bt/bt.zh"
else
  TRAIN_SETS="--train-sets $DATA/train.clean.en $DATA/train.clean.zh"
fi

echo '==> 开始训练 teacher'
echo "    配置: $CONFIG"
echo "    数据: $DATA/train.clean.en"
echo "    输出: $OUT"

"$MARIAN/marian" \
  -c "$CONFIG" \
  $TRAIN_SETS \
  --valid-sets "$DATA/valid.en" "$DATA/valid.zh" \
  --vocabs "$DATA/vocab.model" "$DATA/vocab.model" \
  --model "$OUT/model.npz" \
  --log "$OUT/train.log" \
  --devices $DEVICES \
  --workspace 8000 \
  --seed 1111 \
  2>&1 | tee -a "$OUT/train.log"

echo ''
echo '========================================'
echo 'Teacher 训练完成'
ls -lh "$OUT"/*.npz | tail -3
echo ''
echo '下一步：bash 03-distill.sh'
echo '========================================'