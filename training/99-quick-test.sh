#!/usr/bin/env bash
# ============================================================
# 快速验证：用小数据 + 小模型在单卡上跑通全流程
#
# 目的：验证脚本、数据格式、量化链路都正确，不追求翻译质量
# 耗时：单卡约 3-6 小时
# 产出：deploy-quick/model.intgemm.alphas.bin（约 8MB）
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MARIAN="$WORKDIR/marian-dev/build"
DATA="$WORKDIR/data/quick"
OUT="$WORKDIR/models/quick"
DEPLOY="$WORKDIR/deploy-quick"
VOCAB_SIZE=16000
MAX_SENTENCES=200000      # 只用 20 万句，方便快速迭代

mkdir -p "$DATA" "$OUT" "$DEPLOY"

echo '========================================'
echo '快速验证流程'
echo '========================================'

# ---- 1. 准备小数据集 ----
if [ ! -f "$DATA/train.en" ]; then
  echo '==> 1/5 准备小数据集'
  SRC="$WORKDIR/data/clean/train.clean.en"
  TRG="$WORKDIR/data/clean/train.clean.zh"
  if [ ! -f "$SRC" ]; then
    echo '错误：找不到清洗后的数据，请先运行 01-prepare-data.sh'
    exit 1
  fi
  head -n $MAX_SENTENCES "$SRC" > "$DATA/train.en"
  head -n $MAX_SENTENCES "$TRG" > "$DATA/train.zh"
  head -n 2000 "$WORKDIR/data/clean/valid.en" > "$DATA/valid.en"
  head -n 2000 "$WORKDIR/data/clean/valid.zh" > "$DATA/valid.zh"
  echo "    训练: $(wc -l < "$DATA/train.en") 句"
else
  echo '==> 1/5 小数据集已存在，跳过'
fi

# ---- 2. 小词表 ----
if [ ! -f "$DATA/vocab.model" ]; then
  echo '==> 2/5 训练小词表'
  cat "$DATA/train.en" "$DATA/train.zh" > "$DATA/spm_input.txt"
  python3 - "$DATA" "$VOCAB_SIZE" <<'PYEOF'
import sys, sentencepiece as spm
d, size = sys.argv[1], int(sys.argv[2])
spm.SentencePieceTrainer.train(
    input=f'{d}/spm_input.txt', model_prefix=f'{d}/vocab',
    vocab_size=size, model_type='unigram', character_coverage=0.9995)
print('    done')
PYEOF
else
  echo '==> 2/5 词表已存在，跳过'
fi

# ---- 3. 训练小 teacher ----
if [ ! -f "$OUT/teacher/model.npz" ]; then
  echo '==> 3/5 训练小 teacher（约 1-2 小时）'
  mkdir -p "$OUT/teacher"
  "$MARIAN/marian" \
    -c "$WORKDIR/training/configs/teacher-quick.yml" \
    --train-sets "$DATA/train.en" "$DATA/train.zh" \
    --valid-sets "$DATA/valid.en" "$DATA/valid.zh" \
    --vocabs "$DATA/vocab.model" "$DATA/vocab.model" \
    --model "$OUT/teacher/model.npz" \
    --log "$OUT/teacher/train.log" \
    --devices 0 \
    --workspace 2000 \
    2>&1 | tail -30
else
  echo '==> 3/5 teacher 已训练，跳过'
fi

# ---- 4. 小规模蒸馏 + student ----
echo '==> 4/5 蒸馏并训练 student'
if [ ! -f "$OUT/student/model.npz" ]; then
  mkdir -p "$OUT/student"
  head -n 50000 "$DATA/train.en" > "$DATA/distill.src"
  head -n 50000 "$DATA/train.zh" > "$DATA/distill.ref"
  "$MARIAN/marian-decoder" \
    -m "$OUT/teacher/model.npz" \
    -v "$DATA/vocab.model" "$DATA/vocab.model" \
    -i "$DATA/distill.src" -o "$DATA/distill.teach" \
    --beam-size 2 --mini-batch 16 --skip-cost --quiet --quiet-translation
  "$MARIAN/marian" \
    -c "$WORKDIR/training/configs/student.yml" \
    --train-sets "$DATA/distill.src" "$DATA/distill.ref" \
    --valid-sets "$DATA/valid.en" "$DATA/valid.zh" \
    --vocabs "$DATA/vocab.model" "$DATA/vocab.model" \
    --model "$OUT/student/model.npz" \
    --log "$OUT/student/train.log" \
    --devices 0 --workspace 2000 \
    2>&1 | tail -30
else
  echo '    student 已训练，跳过'
fi

# ---- 5. 量化 ----
echo '==> 5/5 量化'
BEST=$(ls -t "$OUT/student"/model.npz.best-translation.npz 2>/dev/null | head -1)
[ -z "$BEST" ] && BEST="$OUT/student/model.npz"

head -n 200 "$DATA/valid.en" > "$DATA/sample.in"
"$MARIAN/marian-decoder" \
  -m "$BEST" -v "$DATA/vocab.model" "$DATA/vocab.model" \
  --dump-quantmult -i "$DATA/sample.in" -o "$DATA/sample.out" \
  --beam-size 1 --mini-batch 8 --skip-cost --cpu-threads 1 \
  --quiet --quiet-translation 2> "$OUT/quantmults"

python3 "$(dirname "$MARIAN")/scripts/alphas/extract_stats.py" \
  "$OUT/quantmults" "$BEST" "$OUT/alphas.npz" \
  || python3 "$WORKDIR/marian-dev/scripts/alphas/extract_stats.py" \
       "$OUT/quantmults" "$BEST" "$OUT/alphas.npz"

"$MARIAN/marian-conv" -f "$OUT/alphas.npz" -t "$DEPLOY/model.intgemm.alphas.bin" --gemm-type intgemm8
cp "$DATA/vocab.model" "$DEPLOY/vocab.spm"

echo ''
echo '========================================'
echo '快速验证完成！'
ls -lh "$DEPLOY"
echo ''
echo '如果这里成功，说明完整流程可用，可以切到 02-05 脚本跑真实数据'
echo '========================================'