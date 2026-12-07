# Bergamot 模型制作全流程

> 基于 browsermt/students 官方仓库（train-student/README.md）整理。
> 面向从零训练一个 CPU 优化翻译模型（teacher → distilled student → INT8）的完整链路。

---

## 0. 环境要求

| 项目 | 官方要求 | 说明 |
|------|---------|------|
| GPU | **4 × 12GB 显存**（推荐） | 训练 teacher 用 |
| CPU | 支持 AVX2/AVX512 | 蒸馏数据生成与量化 |
| 内存 | 建议 ≥ 32GB | 数据清洗时吃内存 |
| 磁盘 | ≥ 200GB | 平行语料 + 中间产物 |
| 软件 | marian-dev（CPU FBGEMM + CUDA + SentencePiece） | 必须用 Marco 分支 |
| 其他 | GNU parallel、SacreBLEU | |

**编译 marian-dev（必须用 Bergamot 分支）**：

```bash
git clone https://github.com/browsermt/marian-dev.git
cd marian-dev
mkdir build && cd build
cmake .. -DUSE_FBGEMM=ON -DUSE_CUDA=ON -DUSE_SENTENCEPIECE=ON -DCMAKE_BUILD_TYPE=Release
make -j
```

---

## 1. 数据准备

**需要两类数据**：

| 类型 | 用途 | 规模参考 | 来源 |
|------|------|---------|------|
| 平行语料 | 训练翻译 | 数千万句对 | OPUS、ParaCrawl、WikiMatrix |
| 单语语料 | 反向翻译（BT） | 数亿句 | 目标语言语料 |

**清洗**（`clean/` 目录）：

```bash
# 把数据放进 clean/，修改 clean-*.sh 里的变量
./clean/clean-*.sh
```

清洗包含：
- 规则过滤（长度比、语言识别、去重、脏字符）
- 交叉熵过滤（CE filter，用反向小模型给句子打分，剔除翻译质量差的样本）

> 建议先跑一遍，检查 debug 日志里被删的句子，再调 `tools/clean-*.py` 参数。

---

## 2. 训练 Teacher 模型

这一步官方没有给脚本，但 `esen/README.md` 里披露了配置：

```
transformer-big, sBT+BT  →  BLEU 36.5 (en-es)
```

**关键配置**：

```yaml
# data/teacher.yml
type: transformer
dim-emb: 1024
enc-depth: 6
dec-depth: 6
transformer-heads: 16
transformer-dim-ffn: 4096
transformer-ffn-activation: swish
tied-embeddings: true
```

**训练命令（示意）**：

```bash
$MARIAN/marian \
  -c data/teacher.yml \
  -t data/train.bpe.es data/train.bpe.en \
  -v vocab.es.spm vocab.en.spm \
  --train-sets ... \
  --valid-sets ... \
  --mini-batch 512 --maxi-batch 100 --max-length 100 \
  --learn-rate 0.0003 --lr-warmup 16000 \
  --devices 0 1 2 3 \
  --model teacher.npz
```

**sBT（sampled Back-Translation）**：
- 用目标语言的单语数据，让反向模型翻译成源语言
- 生成合成平行数据，扩充训练集
- 这是 BLEU 从 31 提升到 36 的关键

**产出**：`teacher.npz`（体积约 1-2GB）

> 也可以直接下载 Mozilla 训练好的 teacher（`esen/download-models.sh`），省掉这一步。

---

## 3. 生成蒸馏数据（核心步骤）

这就是「teacher → student」的知识传递环节。

```bash
# 1. 配置 teacher
#    data/teacher.yml，指向训练好的 teacher 模型

# 2. 用 teacher 翻译海量源文本
./data/translate-*.sh
```

**做法**：

```
原始平行语料（源 + 参考译文）
        │
        ├──> teacher 翻译源文本 → teacher 输出（高质量）
        │
        └──> 合并成三列数据：源 / 参考译文 / teacher 译文
                 用于 student 的双目标训练
```

**为什么要这样做**：student 从 teacher 的输出里学到「大模型的行为」，比自己直接从数据学效果更好（这就是蒸馏）。

**可选：CE 过滤**

用反向小模型给 teacher 的译文打分，剔除低分样本（翻译失败的句子）：

```bash
cd ce-filter
make
```

---

## 4. 训练词对齐与词表（强烈推荐）

**为什么需要**：lexical shortlist 能在解码时把候选词从 32000 缩小到 50-100，**大幅提速**。

```bash
# 1. 安装工具
./alignment/install.sh

# 2. 训练 SentencePiece 词表（或复用 teacher 的）
./alignment/create-spm-vocab.sh

# 3. 生成对齐与 shortlist
./alignment/generate-alignment-and-shortlist.sh
```

**转成二进制 shortlist（提速 4000 倍）**：

```bash
./marian-conv --shortlist lex.esen.s2t 50 50 0 \
              --dump lex.esen.bin \
              --vocabs vocab.esen.spm vocab.esen.spm
```

-- `50 50 0` = firstNum / bestNum / prune 阈值
-- 这些参数会烘进二进制文件头

---

## 5. 训练 Student 模型

```bash
cd models
./train.sh
```

**关键配置**（对应 tiny11 架构）：

```yaml
# student.yml
type: s2s                    # 简化序列到序列
dim-emb: 256                 # ← 从 1024 砍到 256
dim-rnn: 1024
enc-cell: gru                # ← LSTM 换成 GRU
enc-cell-depth: 1
enc-depth: 6
enc-type: bidirectional
dec-cell: ssru               # ← 关键：单门控简化单元
dec-cell-base-depth: 2
dec-cell-high-depth: 1
dec-depth: 2                 # ← 从 6 层砍到 2 层
tied-embeddings: true
tied-embeddings-src: true
layer-normalization: false
```

**训练数据格式**（三列）**：

```
source ||| reference ||| teacher_output
```

```bash
$MARIAN/marian \
  -c models/student.yml \
  --train-sets models/student.train.src models/student.train.trg \
  --train-sets models/student.train.src models/student.train.teach \
  --guided-alignment ... \
  --mini-batch-fit -w 8000 \
  --learn-rate 0.001 --lr-warmup 8000 \
  --valid-freq 5000 --save-freq 5000 \
  --early-stopping 10 \
  --model models/student.npz
```

**产出**：`student.npz`（约 60MB）

---

## 6. INT8 量化（体积与速度的关键）

参考论文：https://www.aclweb.org/anthology/2020.ngt-1.26/

### 6.1 先微调（减少量化损失）

student 对量化敏感，需要**模拟 8bit 计算并微调**：

```bash
# finetune/finetune.sh
$MARIAN/marian \
  -c models/student.yml \
  --gemm-type intgemm8 \
  --model models/student.npz \
  --finetune-from models/student.npz \
  --learn-rate 0.0001
```

### 6.2 收集量化统计量

```bash
$MARIAN/marian-decoder \
  -m model-finetune.npz.best-bleu-detok.npz \
  -v vocab.spm vocab.spm \
  --dump-quantmult \
  -i speed_intgemm/input.en -o speed_intgemm/output.de \
  --beam-size 1 --mini-batch 32 --maxi-batch 100 \
  --skip-cost --shortlist lex.s2t.bin false \
  --cpu-threads 1 --quiet --quiet-translation 2> quantmults
```

> **重要**：这一步 CPU 线程必须设为 1，否则统计量不一致。

### 6.3 提取 alphas 并量化

```bash
$MARIAN/../scripts/alphas/extract_stats.py \
  quantmults \
  model-finetune.npz.best-bleu-detok.npz \
  model-finetune.npz.best-bleu-detok.alphas.npz

$MARIAN/marian-conv \
  -f model-finetune.npz.best-bleu-detok.alphas.npz \
  -t model-finetune.intgemm.alphas.bin \
  --gemm-type intgemm8
```

**产出**：`model.intgemm.alphas.bin`（**约 17MB**，这就是最终产物）

### 6.4 验证量化模型

```bash
$MARIAN/marian-decoder \
  -m model-finetune.intgemm.alphas.bin \
  -v vocab.spm vocab.spm \
  --int8shiftAlphaAll \
  -i input.en -o output.de \
  --beam-size 1 --mini-batch 32 --skip-cost \
  --shortlist lex.s2t.bin false
```

> `--int8shiftAlphaAll` 是启用 8bit 加速的关键开关。

---

## 7. 打包成可部署的三个文件

最终产物是一组文件：

```
model.esen.intgemm.alphas.bin   ← 模型权重 17MB
lex.50.50.esen.s2t.bin          ← 词对齐 + shortlist
vocab.esen.spm                  ← SentencePiece 词表
```

Bergamot 运行时加载这三个文件即可翻译。

---

## 质量数据参考（官方 esen tiny11）

| 指标 | 数值 |
|------|------|
| BLEU (FLORES) | 27.5 |
| COMET | 0.8513 |
| 模型体积 | 17 MB |
| 架构 | tiny (6 层编码器 / 2 层解码器) |
| 词表 | 32000 (SentencePiece) |

作为对比：teacher 在 newstest2013 上 BLEU 35.4，student 保留约 78%，但体积缩小到 1/40。

---

## 难点与建议

### 主要门槛

| 环节 | 难度 | 说明 |
|------|------|------|
| 数据 | ★★★★ | 数十亿句平行语料 + 大量清洗工作 |
| Teacher 训练 | ★★★★ | 4 卡 GPU，数天到数周 |
| 蒸馏 | ★★ | 有现成脚本，但耗时长 |
| Student 训练 | ★★★ | 需要调参，BLEU 掉多少靠经验 |
| 量化 | ★★ | 流程固定，但 fine-tune 需要 GPU |

### 现实建议

**阶段一：先跑通离线推理**
- 用 Mozilla 训练好的模型（`firefox-translations-models`，84 个语言对）
- 验证 Bergamot 运行时在 Node/VS Code 里能不能跑
- 这一步不涉及训练，几天能出结果

**阶段二：复现训练流程（小规模）**
- 选一个数据量小的语言对（如 en-nl）
- 用公开语料（OPUS），几百万句对
- 单卡或云 GPU（如 Colab / RunPod），跑通全流程
- 得到 BLEU 可能只有 20 出头，但流程验证了

**阶段三：提升质量**
- 增加数据量
- 加 sBT 反向翻译
- 加 CE 过滤
- 调超参

### 本机情况

```
CPU: i5-13500H (12 核)
RAM: 15.7 GB
磁盘: 56 GB 可用
GPU: 无 NVIDIA GPU
```

**结论**：本机无法训练 teacher（需要 4×12GB GPU），也无法做量化 fine-tune。

可行的本地工作是：
- 数据清洗（CPU 密集，内存要够）
- 用已训练模型做推理验证
- 蒸馏数据生成（如果有 teacher 模型）

训练本身必须用云 GPU。

---

## 参考链接

| 资源 | 地址 |
|------|------|
| 训练脚本仓库 | https://github.com/browsermt/students |
| 详细教程 | https://github.com/browsermt/students/tree/main/train-student |
| Marian 分支 | https://github.com/browsermt/marian-dev |
| 预训练模型 | https://github.com/mozilla/firefox-translations-models |
| Bergamot 项目 | https://browser.mt/ |
| 量化论文 | https://aclanthology.org/2020.ngt-1.26/ |
| WASM 运行时 | https://github.com/browsermt/bergamot-translator |
