#!/usr/bin/env bash
# ============================================================
# 阶段 3：训练 Student 模型（tiny11 架构）
#
# 关键：用双目标训练 —— 同时学人工参考译文和 teacher 译文
# 耗时：单卡 24GB 约 8-16 小时
# 产出：$WORKDIR/models/student/model.npz
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MARIAN="$WORKDIR/marian-dev/build"
DATA="$WORKDIR/data/clean"
DISTILL="$WORKDIR/data/distill"
OUT="$WORKDIR/models/student"
CONFIG="$WORKDIR/training/configs/student.yml"
mkdir -p "$OUT"

N_GPU=$(nvidia-smi -L 2>/dev/null | wc -l || echo 0)
if [ "$N_GPU" -eq 0 ]; then
  echo '错误：未检测到 GPU'
  exit 1
fi
DEVICES=$(seq -s ' ' 0 $((N_GPU - 1)))
echo "==> 使用 GPU: $DEVICES"

# 检查蒸馏数据
if [ ! -f "$DISTILL/student.train.teach" ]; then
  echo '错误：缺少蒸馏数据，请先运行 03-distill.sh'
  exit 1
fi

echo '==> 训练 student 模型'
echo '    双目标：人工参考译文 + teacher 译文'

# ------------------------------------------------------------
# 双目标训练：两对 train-sets，共享源语言
#   第 1 对：源 -> 人工参考（保证不偏离真实分布）
#   第 2 对：源 -> teacher 译文（学习 teacher 的行为）
# ------------------------------------------------------------
"$MARIAN/marian" \
  -c "$CONFIG" \
  --train-sets "$DISTILL/student.train.src" "$DISTILL/student.train.ref" \
  --train-sets "$DISTILL/student.train.src" "$DISTILL/student.train.teach" \
  --valid-sets "$DATA/valid.en" "$DATA/valid.zh" \
  --vocabs "$DATA/vocab.model" "$DATA/vocab.model" \
  --model "$OUT/model.npz" \
  --log "$OUT/train.log" \
  --devices $DEVICES \
  --workspace 4000 \
  --seed 1111 \
  --guided-alignment none \
  2>&1 | tee -a "$OUT/train.log"

echo ''
echo '========================================'
echo 'Student 训练完成'
ls -lh "$OUT"/*.npz | tail -3
echo ''
echo '下一步：bash 05-quantize.sh'
echo '========================================'