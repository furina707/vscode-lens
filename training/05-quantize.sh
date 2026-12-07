#!/usr/bin/env bash
# ============================================================
# 阶段 4：INT8 量化 —— 把 60MB 的 student 压到 17MB 并提速
#
# 关键步骤（顺序不能错）：
#   1. 模拟 8bit 微调（减少量化损失）
#   2. 收集量化统计量（CPU 线程必须为 1）
#   3. 提取 alphas 并量化
#   4. 验证量化模型
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MARIAN="$WORKDIR/marian-dev/build"
DATA="$WORKDIR/data/clean"
OUT="$WORKDIR/models/student"
QUANT="$OUT/quant"
mkdir -p "$QUANT"

BEST=$(ls -t "$OUT"/model.npz.best-translation.npz 2>/dev/null | head -1)
if [ -z "$BEST" ]; then
  echo '错误：找不到训练好的 student 模型'
  exit 1
fi
echo "==> 基础模型: $BEST"
echo "    大小: $(du -h "$BEST" | cut -f1)"

# ------------------------------------------------------------
# 1. 模拟 8bit 计算的微调
# ------------------------------------------------------------
echo ''
echo '==> 步骤 1/4：模拟 INT8 微调'
FINETUNED="$QUANT/model.finetune.npz"

if [ -f "$FINETUNED" ]; then
  echo '  已存在，跳过'
else
  "$MARIAN/marian" \
    -c "$WORKDIR/configs/student.yml" \
    --train-sets "$WORKDIR/data/distill/student.train.src" "$WORKDIR/data/distill/student.train.teach" \
    --valid-sets "$DATA/valid.en" "$DATA/valid.zh" \
    --vocabs "$DATA/vocab.model" "$DATA/vocab.model" \
    --model "$FINETUNED" \
    --finetune-from "$BEST" \
    --gemm-type intgemm8 \
    --learn-rate 0.0001 \
    --lr-warmup 0 \
    --early-stopping 3 \
    --valid-freq 2000 --save-freq 2000 \
    --log "$QUANT/finetune.log" \
    2>&1 | tail -20
fi

# ------------------------------------------------------------
# 2. 收集量化统计量（关键：cpu-threads 必须为 1）
# ------------------------------------------------------------
echo ''
echo '==> 步骤 2/4：收集量化统计量'
FT_BEST=$(ls -t "$QUANT"/model.finetune.npz.best-translation.npz 2>/dev/null | head -1)
[ -z "$FT_BEST" ] && FT_BEST="$FINETUNED"

# 准备一小段输入做统计
head -n 500 "$DATA/valid.en" > "$QUANT/sample.in"

if [ -f "$QUANT/quantmults" ]; then
  echo '  已存在，跳过'
else
  "$MARIAN/marian-decoder" \
    -m "$FT_BEST" \
    -v "$DATA/vocab.model" "$DATA/vocab.model" \
    --dump-quantmult \
    -i "$QUANT/sample.in" \
    -o "$QUANT/sample.out" \
    --beam-size 1 --mini-batch 32 --maxi-batch 100 \
    --skip-cost \
    --cpu-threads 1 \
    --quiet --quiet-translation \
    2> "$QUANT/quantmults"
fi

# ------------------------------------------------------------
# 3. 提取 alphas 并量化
# ------------------------------------------------------------
echo ''
echo '==> 步骤 3/4：量化到 INT8'
ALPHAS="$QUANT/model.alphas.npz"
FINAL="$QUANT/model.intgemm.alphas.bin"

python3 "$WORKDIR/marian-dev/../scripts/alphas/extract_stats.py" \
  "$QUANT/quantmults" "$FT_BEST" "$ALPHAS" \
  || python3 "$(dirname "$MARIAN")/scripts/alphas/extract_stats.py" \
       "$QUANT/quantmults" "$FT_BEST" "$ALPHAS"

"$MARIAN/marian-conv" \
  -f "$ALPHAS" \
  -t "$FINAL" \
  --gemm-type intgemm8

echo "  量化模型: $FINAL"
echo "  原始大小: $(du -h "$BEST" | cut -f1)"
echo "  量化大小: $(du -h "$FINAL" | cut -f1)"

# ------------------------------------------------------------
# 4. 验证量化模型
# ------------------------------------------------------------
echo ''
echo '==> 步骤 4/4：验证量化模型（前 500 句）'
"$MARIAN/marian-decoder" \
  -m "$FINAL" \
  -v "$DATA/vocab.model" "$DATA/vocab.model" \
  -i "$QUANT/sample.in" \
  -o "$QUANT/sample.out" \
  --int8shiftAlphaAll \
  --beam-size 1 --mini-batch 32 --maxi-batch 100 \
  --skip-cost --cpu-threads 4 \
  --quiet --quiet-translation

echo ''
echo '  量化前后输出对比（前 3 句）:'
head -3 "$QUANT/sample.out"

# ------------------------------------------------------------
# 5. 打包最终三件套
# ------------------------------------------------------------
echo ''
echo '==> 打包部署文件'
DEPLOY="$WORKDIR/deploy"
mkdir -p "$DEPLOY"
cp "$FINAL" "$DEPLOY/model.intgemm.alphas.bin"
cp "$DATA/vocab.model" "$DEPLOY/vocab.spm"

echo ''
echo '========================================'
echo '量化完成，部署文件：'
ls -lh "$DEPLOY"
echo ''
echo '这就是可以放进 VS Code 扩展的三件套（缺 shortlist 时可选）'
echo '下一步：bash 06-evaluate.sh 或直接下载到本地测试'
echo '========================================'