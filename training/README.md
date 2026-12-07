# Bergamot 训练脚本包

在云 GPU 平台上训练一个 CPU 优化的中英翻译模型，走通 teacher → 蒸馏 → student → INT8 量化 全流程。

---

## 快速开始（在算力平台上）

```bash
# 1. 上传整个 training/ 目录到机器上，或 git clone 本仓库
cd /root/vscode-lens

# 2. 安装环境（20-40 分钟）
bash training/00-install-env.sh

# 3. 准备数据（1-3 小时）
bash training/01-prepare-data.sh

# 4. 训练 teacher（单卡 24GB 约 2-4 天；4 卡约 12-24 小时）
bash training/02-train-teacher.sh

# 5. 生成蒸馏数据（2-8 小时）
bash training/03-distill.sh

# 6. 训练 student（8-16 小时）
bash training/04-train-student.sh

# 7. 量化到 INT8（30 分钟）
bash training/05-quantize.sh

# 8. 评估质量
bash training/06-evaluate.sh
```

---

## 脚本说明

| 脚本 | 作用 | 耗时 | 产出 |
|------|------|------|------|
| `00-install-env.sh` | 编译 marian-dev（FBGEMM+CUDA+SP） | 20-40 min | `marian-dev/build/marian` |
| `01-prepare-data.sh` | 下载 OPUS 语料、清洗、训练词表 | 1-3 h | `data/clean/` |
| `02-train-teacher.sh` | 训练 transformer-big | 12h-4d | `models/teacher/model.npz` |
| `03-distill.sh` | teacher 翻译语料，组装三列数据 | 2-8 h | `data/distill/student.train.*` |
| `04-train-student.sh` | 训练 tiny11 student（双目标） | 8-16 h | `models/student/model.npz` |
| `05-quantize.sh` | INT8 量化 | 30 min | `deploy/model.intgemm.alphas.bin` |
| `06-evaluate.sh` | 计算 BLEU | 10 min | 质量报告 |

---

## 目录结构

```
vscode-lens/
├── training/
│   ├── 00-install-env.sh
│   ├── 01-prepare-data.sh
│   ├── 02-train-teacher.sh
│   ├── 03-distill.sh
│   ├── 04-train-student.sh
│   ├── 05-quantize.sh
│   ├── 06-evaluate.sh
│   └── configs/
│       ├── teacher.yml       # transformer-big 配置
│       └── student.yml       # tiny11 配置
├── data/                     # 训练时生成
│   ├── raw/                  # 原始下载
│   ├── clean/                # 清洗后 + 词表
│   └── distill/              # 蒸馏数据
├── models/                   # 训练时生成
│   ├── teacher/
│   └── student/
│       └── quant/            # 量化中间产物
└── deploy/                   # 最终部署文件
    ├── model.intgemm.alphas.bin   # 17-40MB
    └── vocab.spm
```

所有路径相对于仓库根目录，脚本会自动推导，无需手动设置。

---

## 算力需求

### 最小可行配置（跑通流程，BLEU 约 18-22）

| 项目 | 要求 |
|------|------|
| GPU | 1 × RTX 3090 / 4090（24GB） |
| 数据 | 300-800 万句对 |
| 时间 | 约 20-30 小时 |
| 成本 | AutoDL 约 ¥50-100 |

### 推荐配置（质量可用，BLEU 约 24-27）

| 项目 | 要求 |
|------|------|
| GPU | 4 × A100 40GB 或 2 × A100 80GB |
| 数据 | 2000-5000 万句对 + sBT |
| 时间 | 3-5 天 |
| 成本 | 约 ¥800-2000 |

---

## 分阶段执行建议

### 阶段 A：先验证流程（推荐先做）

只改一个地方，用**极小的数据**快速跑通：

```bash
# 在 01-prepare-data.sh 里，只保留一个语料源
# 并把验证集之外的训练数据截断到 50 万句
head -n 500000 data/clean/train.clean.en > data/clean/train.small.en
head -n 500000 data/clean/train.clean.zh > data/clean/train.small.zh
```

然后改 `02-train-teacher.sh` 用 small 数据，`teacher.yml` 里把 `dim-emb` 降到 512、层数降到 4。这样单卡几小时就能出结果，BLEU 可能只有 15，但**全流程验证完毕**。

### 阶段 B：提升质量

流程通了之后：
1. 恢复完整数据
2. 恢复 teacher 到 big 配置
3. 加 sBT 反向翻译（`USE_BT=1 bash 02-train-teacher.sh`）

---

## 常见问题

### 编译 marian-dev 失败

**报错找不到 FBGEMM**：
```bash
cd marian-dev
git submodule update --init --recursive
```

**CUDA 架构不匹配**：改 `00-install-env.sh` 里的 `-DCMAKE_CUDA_ARCHITECTURES=80`
（3090/4090 用 86，A100 用 80，V100 用 70）

### 数据下载慢

OPUS 服务器在欧洲，国内可先用代理下载 zip 再上传，或改用 HF Datasets：
```bash
pip install datasets
python -c "from datasets import load_dataset; load_dataset('Helsinki-NLP/opus-100','en-zh')"
```

### 显存不够

改 `teacher.yml`：
```yaml
mini-batch: 256      # 从 512 降到 256
max-length: 70       # 从 100 降到 70
```
或启用梯度累积（marian 用 `--mini-batch-fit` 自动处理）。

### BLEU 太低

按优先级排查：
1. **数据量**：< 300 万句对很难超过 20
2. **训练是否收敛**：看 `train.log` 里 valid ce-mean-words 是否还在降
3. **清洗过度**：检查 `01-prepare-data.sh` 输出的清洗比例，> 70% 说明过滤太狠
4. **student 训练不足**：把 `early-stopping` 从 10 加到 20

### 量化后质量掉太多

说明 student 对量化敏感。改 `05-quantize.sh`：
```bash
# fine-tune 时降低学习率，跑更多轮
--learn-rate 0.00005 \
--early-stopping 8 \
```

---

## 训练完成后

把 `deploy/` 目录下两个文件下载到本地：

```
model.intgemm.alphas.bin    # 模型（17-40MB）
vocab.spm                   # 词表（约 800KB）
```

这两个文件可以：
1. 放进 VS Code 扩展，用 Bergamot WASM 运行时做本地翻译
2. 用 `marian-decoder` 直接命令行使用
3. 转成 ONNX 用其他推理框架

---

## 参考

| 资源 | 地址 |
|------|------|
| 完整理论说明 | [bergamot-model-training.md](../docs/bergamot-model-training.md) |
| 官方训练脚本 | https://github.com/browsermt/students |
| 预训练模型 | https://github.com/mozilla/firefox-translations-models |
| 量化论文 | https://aclanthology.org/2020.ngt-1.26/ |
