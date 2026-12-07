#!/usr/bin/env bash
# ============================================================
# 阶段 2：知识蒸馏 —— 用 teacher 翻译海量语料，生成 student 训练数据
#
# 原理：student 学习 teacher 的输出（软标签），比只学人工参考译文效果更好
# 产出：三列数据 source ||| reference ||| teacher_output
# 耗时：取决于语料量，通常 2-8 小时
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MARIAN="$WORKDIR/marian-dev/build"
DATA="$WORKDIR/data/clean"
TEACHER="$WORKDIR/models/teacher"
OUT="$WORKDIR/models/student"
DISTILL="$WORKDIR/data/distill"
mkdir -p "$OUT" "$DISTILL"

# 找到最好的 teacher 检查点
TEACHER_MODEL=$(ls -t "$TEACHER"/model.npz.best-translation.npz 2>/dev/null | head -1)
if [ -z "$TEACHER_MODEL" ]; then
  TEACHER_MODEL=$(ls -t "$TEACHER"/model.npz 2>/dev/null | head -1)
fi
if [ -z "$TEACHER_MODEL" ]; then
  echo "错误：找不到 teacher 模型，请先运行 02-train-teacher.sh"
  exit 1
fi
echo "==> 使用 teacher: $TEACHER_MODEL"

# ------------------------------------------------------------
# 1. 用 teacher 翻译训练集的源语言部分
# ------------------------------------------------------------
echo '==> 生成 teacher 译文（这是蒸馏的核心数据）'
echo "    输入: $DATA/train.clean.en"

if [ -f "$DISTILL/teacher_out.zh" ]; then
  echo '  已存在 teacher 译文，跳过（如需重跑请删除后重试）'
else
  "$MARIAN/marian-decoder" \
    -m "$TEACHER_MODEL" \
    -v "$DATA/vocab.model" "$DATA/vocab.model" \
    -i "$DATA/train.clean.en" \
    -o "$DISTILL/teacher_out.zh" \
    --beam-size 4 \
    --mini-batch 16 \
    --maxi-batch 100 \
    --maxi-batch-sort src \
    --skip-cost \
    --quiet-translation \
    --log "$DISTILL/decoder.log"
fi

echo "  teacher 译文行数: $(wc -l < "$DISTILL/teacher_out.zh")"

# ------------------------------------------------------------
# 2. 组装三列训练数据
# ------------------------------------------------------------
echo '==> 组装蒸馏训练数据'

paste -d '\t' \
  "$DATA/train.clean.en" \
  "$DATA/train.clean.zh" \
  "$DISTILL/teacher_out.zh" \
  > "$DISTILL/student.train.tsv"

echo "  三列数据行数: $(wc -l < "$DISTILL/student.train.tsv")"

python3 - <<'PYEOF'
from pathlib import Path

dist = Path('/root/bergamot/data/distill')
out = Path('/root/bergamot/data/distill')

src_lines, ref_lines, teach_lines = [], [], []
with open(dist / 'student.train.tsv', encoding='utf-8') as f:
    for line in f:
        parts = line.rstrip('\n').split('\t')
        if len(parts) != 3:
            continue
        s, r, t = parts
        if not s.strip() or not r.strip() or not t.strip():
            continue
        src_lines.append(s)
        ref_lines.append(r)
        teach_lines.append(t)

(out / 'student.train.src').write_text('\n'.join(src_lines) + '\n', encoding='utf-8')
(out / 'student.train.ref').write_text('\n'.join(ref_lines) + '\n', encoding='utf-8')
(out / 'student.train.teach').write_text('\n'.join(teach_lines) + '\n', encoding='utf-8')

print(f'  student 训练数据: {len(src_lines)} 行')
print('    .src   = 源语言')
print('    .ref   = 人工参考译文')
print('    .teach = teacher 译文（蒸馏目标）')
PYEOF

echo ''
echo '========================================'
echo '蒸馏数据准备完成'
ls -lh "$DISTILL"/student.train.*
echo ''
echo '下一步：bash 04-train-student.sh'
echo '========================================'