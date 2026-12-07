#!/usr/bin/env bash
# ============================================================
# 数据准备：下载 + 清洗英中平行语料
#
# 用法：bash 01-prepare-data.sh
# 预计耗时：1-3 小时（取决于网速）
# 磁盘占用：约 20-40 GB
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
SRC_LANG="${SRC_LANG:-en}"
TRG_LANG="${TRG_LANG:-zh}"
DATA="$WORKDIR/data"
mkdir -p "$DATA/raw" "$DATA/clean"
cd "$DATA"

echo "==> 语言对: $SRC_LANG -> $TRG_LANG"

# ------------------------------------------------------------
# 1. 下载平行语料（OPUS）
# ------------------------------------------------------------
# OPUS 提供多种中英平行语料，这里选三个质量较好的
download_opus() {
  local name="$1"  # 如 OpenSubtitles
  local pair="$2"  # 如 en-zh
  local out="$DATA/raw/${name}.${pair}"
  if [ -f "$out.zip" ]; then echo "  已存在，跳过 $name"; return; fi
  echo "  下载 $name ($pair)..."
  wget -q --show-progress -O "$out.zip" \
    "https://object.pouta.csc.fi/OPUS-${name}/v1/moses/${pair}.txt.zip" || {
      echo "  下载失败: $name"; rm -f "$out.zip"; return;
    }
  unzip -o -q "$out.zip" -d "$DATA/raw/${name}"
  echo "  完成 $name"
}

echo '==> 下载 OPUS 语料（选择几个高质量领域）'
download_opus "OpenSubtitles" "en-zh"
download_opus "News-Commentary" "en-zh"
download_opus "TED2020" "en-zh"
download_opus "WikiMatrix" "en-zh"

# ------------------------------------------------------------
# 2. 合并所有语料到统一文件
# ------------------------------------------------------------
echo '==> 合并语料'
: > "$DATA/all.${SRC_LANG}-${TRG_LANG}.${SRC_LANG}"
: > "$DATA/all.${SRC_LANG}-${TRG_LANG}.${TRG_LANG}"

for d in "$DATA"/raw/OpenSubtitles/* "$DATA"/raw/News-Commentary/* \
         "$DATA"/raw/TED2020/* "$DATA"/raw/WikiMatrix/*; do
  [ -d "$d" ] || continue
  # OPUS 解压后文件名形如 OpenSubtitles.en-zh.en / .zh
  f_src=$(find "$d" -name "*.${SRC_LANG}" | head -1)
  f_trg=$(find "$d" -name "*.${TRG_LANG}" | head -1)
  if [ -n "$f_src" ] && [ -n "$f_trg" ]; then
    paste -d '\t' "$f_src" "$f_trg" >> "$DATA/all.pairs.tsv"
  fi
done

if [ ! -f "$DATA/all.pairs.tsv" ]; then
  echo '错误：没有找到可用的平行语料，请检查下载是否成功'
  exit 1
fi

echo "  原始句对数: $(wc -l < "$DATA/all.pairs.tsv")"

# ------------------------------------------------------------
# 3. 清洗
# ------------------------------------------------------------
echo '==> 清洗数据'
python3 - <<'PYEOF'
import sys, re, io, random
from pathlib import Path

DATA = Path(sys.argv[1] if len(sys.argv) > 1 else '/root/bergamot/data')

# 规则：长度比、去空、去重复、去长度极端、去纯符号
def clean_pairs(inp, out_src, out_trg):
    seen = set()
    n_in = n_out = 0
    with open(inp, encoding='utf-8', errors='ignore') as f, \
         open(out_src, 'w', encoding='utf-8') as fs, \
         open(out_trg, 'w', encoding='utf-8') as ft:
        for line in f:
            n_in += 1
            parts = line.rstrip('\n').split('\t')
            if len(parts) != 2:
                continue
            src, trg = parts[0].strip(), parts[1].strip()
            if not src or not trg:
                continue
            # 长度过滤
            if len(src) < 2 or len(trg) < 1:
                continue
            if len(src) > 500 or len(trg) > 500:
                continue
            # 长度比过滤（中英比例差异大，放宽到 4 倍）
            ratio = len(src) / max(len(trg), 1)
            if ratio > 4 or ratio < 0.15:
                continue
            # 源文过短且无字母/汉字
            if not re.search(r'[A-Za-z\u4e00-\u9fa5]', src):
                continue
            # 去重
            key = src + '\x00' + trg
            if key in seen:
                continue
            seen.add(key)
            fs.write(src + '\n')
            ft.write(trg + '\n')
            n_out += 1
    print(f'  清洗: {n_in} -> {n_out} 句对')
    return n_out

pair = DATA / 'all.pairs.tsv'
src = DATA / 'clean' / 'train.en'
trg = DATA / 'clean' / 'train.zh'
src.parent.mkdir(parents=True, exist_ok=True)
clean_pairs(pair, src, trg)

# 划分验证集（取 3000 句）
lines_src = src.read_text(encoding='utf-8').splitlines()
lines_trg = trg.read_text(encoding='utf-8').splitlines()
n_val = min(3000, len(lines_src) // 100)
val_src = src.parent / 'valid.en'
val_trg = src.parent / 'valid.zh'
val_src.write_text('\n'.join(lines_src[:n_val]) + '\n', encoding='utf-8')
val_trg.write_text('\n'.join(lines_trg[:n_val]) + '\n', encoding='utf-8')

train_src = src.parent / 'train.clean.en'
train_trg = src.parent / 'train.clean.zh'
train_src.write_text('\n'.join(lines_src[n_val:]) + '\n', encoding='utf-8')
train_trg.write_text('\n'.join(lines_trg[n_val:]) + '\n', encoding='utf-8')

print(f'  训练集: {len(lines_src) - n_val} 句')
print(f'  验证集: {n_val} 句')
PYEOF

# ------------------------------------------------------------
# 4. 训练 SentencePiece 词表
# ------------------------------------------------------------
echo '==> 训练 SentencePiece 词表（词表大小 32000）'

# 合并源和目标文本用于联合词表
cat "$DATA/clean/train.clean.en" "$DATA/clean/train.clean.zh" > "$DATA/clean/spm_input.txt"

python3 - <<'PYEOF'
import sentencepiece as spm
import sys
spm.SentencePieceTrainer.train(
    input='/root/bergamot/data/clean/spm_input.txt',
    model_prefix='/root/bergamot/data/clean/vocab',
    vocab_size=32000,
    model_type='unigram',
    character_coverage=0.9995,
    num_threads=16,
)
print('  词表已生成: vocab.model / vocab.vocab')
PYEOF

echo ''
echo '========================================'
echo '数据准备完成：'
echo "  训练集: $DATA/clean/train.clean.en / .zh"
echo "  验证集: $DATA/clean/valid.en / .zh"
echo "  词表:   $DATA/clean/vocab.model"
echo ''
echo '统计:'
wc -l "$DATA/clean/train.clean.en" "$DATA/clean/valid.en"
echo ''
echo '下一步：bash 02-train-teacher.sh'
echo '========================================'
