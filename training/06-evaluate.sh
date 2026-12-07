#!/usr/bin/env bash
# ============================================================
# 阶段 5：评估模型质量（BLEU / COMET）
#
# 用法：bash 06-evaluate.sh
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MARIAN="$WORKDIR/marian-dev/build"
DATA="$WORKDIR/data/clean"
QUANT="$WORKDIR/models/student/quant"
DEPLOY="$WORKDIR/deploy"

echo '==> 在验证集上评估'

# 优先用量化模型，没有则用原始 student
if [ -f "$DEPLOY/model.intgemm.alphas.bin" ]; then
  MODEL="$DEPLOY/model.intgemm.alphas.bin"
  EXTRA="--int8shiftAlphaAll"
  echo "    模型: 量化版"
else
  MODEL=$(ls -t "$WORKDIR/models/student"/model.npz.best-translation.npz 2>/dev/null | head -1)
  EXTRA=""
  echo "    模型: 原始 student"
fi

VOCAB="$DEPLOY/vocab.spm"
[ -f "$VOCAB" ] || VOCAB="$DATA/vocab.model"

echo "    验证集: $DATA/valid.en"

"$MARIAN/marian-decoder" \
  -m "$MODEL" \
  -v "$VOCAB" "$VOCAB" \
  -i "$DATA/valid.en" \
  -o "$QUANT/eval.out" \
  --beam-size 4 \
  --mini-batch 16 --maxi-batch 100 \
  --skip-cost \
  --cpu-threads 8 \
  $EXTRA \
  --quiet --quiet-translation

echo ''
echo '==> 计算 BLEU'
python3 - <<'PYEOF'
import sacrebleu
from pathlib import Path

ref = Path('/root/bergamot/data/clean/valid.zh').read_text(encoding='utf-8').strip().split('\n')
hyp_path = Path('/root/bergamot/models/student/quant/eval.out')
hyp = hyp_path.read_text(encoding='utf-8').strip().split('\n')

n = min(len(ref), len(hyp))
ref, hyp = ref[:n], hyp[:n]

# 中文用字符级 BLEU
bleu = sacrebleu.corpus_bleu(hyp, [ref], tokenize='zh')
print(f'  BLEU: {bleu.score:.2f}')
print()
print('  参考值对比（英文→中文，FLORES/newstest）:')
print('    Mozilla 官方 en-zh:  约 25-28')
print('    Google 翻译:         约 30-33')
print('    本模型：             ' + f'{bleu.score:.1f}')
print()
if bleu.score < 15:
    print('  提示：分数偏低，可能原因：数据量不足、训练不充分、或清洗过度')
elif bleu.score < 22:
    print('  提示：流程已跑通，可增加数据量或训练轮次继续提升')
else:
    print('  提示：质量达标，可以部署')
PYEOF

echo ''
echo '==> 翻译示例（前 5 句）'
head -5 "$QUANT/eval.out"

echo ''
echo '========================================'
echo '评估完成'
echo '========================================'