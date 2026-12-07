#!/usr/bin/env bash
# ============================================================
# Bergamot 训练环境安装脚本
#
# 适用：Ubuntu 20.04/22.04 + NVIDIA GPU（算力平台容器）
# 用法：bash 00-install-env.sh
# 预计耗时：20-40 分钟（取决于网速与编译核数）
# ============================================================
set -euo pipefail

WORKDIR="${WORKDIR:-/root/bergamot}"
mkdir -p "$WORKDIR"
cd "$WORKDIR"

echo "==> 工作目录: $WORKDIR"
echo "==> GPU 信息:"
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader || echo '警告：未检测到 GPU，只能做数据准备'

# ------------------------------------------------------------
# 1. 系统依赖
# ------------------------------------------------------------
echo '==> 安装系统依赖'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  build-essential cmake git wget curl unzip pkg-config \
  libboost-system-dev libboost-thread-dev libboost-filesystem-dev \
  libboost-program-options-dev libboost-test-dev \
  zlib1g-dev libbz2-dev liblzma-dev libssl-dev \
  python3-pip python3-dev parallel \
  > /dev/null

pip3 install --quiet sacrebleu sentencepiece

# ------------------------------------------------------------
# 2. 编译 marian-dev（Bergamot 分支，带 FBGEMM + SentencePiece）
# ------------------------------------------------------------
if [ ! -d "$WORKDIR/marian-dev" ]; then
  echo '==> 克隆 marian-dev（Bergamot 分支）'
  git clone --depth 1 --recursive https://github.com/browsermt/marian-dev.git
fi

cd "$WORKDIR/marian-dev"
mkdir -p build
cd build

echo '==> 配置 CMake'
# USE_CUDA: 有 GPU 时启用；USE_FBGEMM: CPU 推理加速
CUDA_FLAG=ON
if ! command -v nvcc >/dev/null 2>&1; then
  echo '  未找到 nvcc，禁用 CUDA 编译'
  CUDA_FLAG=OFF
fi

cmake .. \
  -DCMAKE_BUILD_TYPE=Release \
  -DUSE_FBGEMM=ON \
  -DUSE_SENTENCEPIECE=ON \
  -DUSE_CUDA=$CUDA_FLAG \
  -DCMAKE_CUDA_ARCHITECTURES=80 \
  > /dev/null

echo '==> 编译（约 10-30 分钟）'
make -j"$(nproc)" > /dev/null

echo '==> 验证产物'
ls -lh marian marian-decoder marian-conv

# ------------------------------------------------------------
# 3. 克隆训练脚本参考
# ------------------------------------------------------------
cd "$WORKDIR"
if [ ! -d "students" ]; then
  echo '==> 克隆官方训练脚本（供参考）'
  git clone --depth 1 https://github.com/browsermt/students.git
fi

# ------------------------------------------------------------
# 4. 环境自检
# ------------------------------------------------------------
echo ''
echo '========================================'
echo '安装完成，自检结果：'
echo '========================================'
echo -n 'marian:        '; "$WORKDIR/marian-dev/build/marian" --version 2>&1 | head -1
echo -n 'marian-decoder:'; "$WORKDIR/marian-dev/build/marian-decoder" --version 2>&1 | head -1
echo -n 'sacrebleu:     '; python3 -c 'import sacrebleu; print(sacrebleu.__version__)' 2>/dev/null || echo 'missing'
echo -n 'sentencepiece: '; python3 -c 'import sentencepiece; print(sentencepiece.__version__)' 2>/dev/null || echo 'missing'
echo -n 'GPU:           '; nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1 || echo 'none'
echo ''
echo '下一步：bash 01-prepare-data.sh'