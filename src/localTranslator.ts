/**
 * 本地离线翻译引擎（基于 ONNX 模型）。
 *
 * 模型：Helsinki-NLP/opus-mt-en-zh 的量化 ONNX 版本（约 107MB）
 * 运行时：@huggingface/transformers（自带 onnxruntime）
 *
 * 特点：完全离线、无 API Key、无频率限制；首次加载约 1.7 秒，之后约 1 秒/句。
 */

import * as path from 'path';
import * as fs from 'fs';

/** 与 translator.ts 中的结果结构保持一致 */
export interface LocalTranslateResult {
  text: string;
  engine: 'local';
}

type PipelineFn = (
  text: string | string[],
  options?: { max_new_tokens?: number }
) => Promise<{ translation_text: string }[]>;

/** 缓存的 pipeline 实例，避免重复加载模型 */
let pipelineCache: PipelineFn | undefined;
let loadingPromise: Promise<PipelineFn> | undefined;

/** 模型目录名（扩展内置或用户数据目录） */
const MODEL_DIR_NAME = 'en-zh-onnx';

/**
 * 查找模型目录。依次尝试：
 *  1. 扩展内置的 models/
 *  2. globalStorage 里用户下载的模型
 */
export function findModelDir(extensionPath: string, globalStoragePath: string): string | undefined {
  const candidates = [
    path.join(extensionPath, 'models', MODEL_DIR_NAME),
    path.join(globalStoragePath, 'models', MODEL_DIR_NAME)
  ];
  for (const dir of candidates) {
    const encoder = path.join(dir, 'onnx', 'encoder_model_quantized.onnx');
    const decoder = path.join(dir, 'onnx', 'decoder_model_quantized.onnx');
    const decoderMerged = path.join(dir, 'onnx', 'decoder_model_merged_quantized.onnx');
    if (fs.existsSync(encoder) && (fs.existsSync(decoder) || fs.existsSync(decoderMerged))) {
      return dir;
    }
  }
  return undefined;
}

/**
 * 加载本地翻译管道。并发调用会共享同一次加载。
 */
export async function loadLocalPipeline(modelRoot: string): Promise<PipelineFn> {
  if (pipelineCache) { return pipelineCache; }
  if (loadingPromise) { return loadingPromise; }

  loadingPromise = (async () => {
    // 延迟 require，避免扩展启动时就加载 107MB 的运行时
    const transformers = require('@huggingface/transformers');
    const { pipeline, env } = transformers;

    // 只允许本地模型，禁止联网
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    // modelRoot 的父目录作为根，dirname 作为模型名
    env.localModelPath = path.dirname(modelRoot);

    const modelName = path.basename(modelRoot);
    const translator = await pipeline('translation', modelName, {
      dtype: 'q8',
      device: 'cpu'
    });

    pipelineCache = translator as unknown as PipelineFn;
    return pipelineCache;
  })();

  try {
    return await loadingPromise;
  } finally {
    loadingPromise = undefined;
  }
}

/** 需要在译文中保留原文的专有名词 */
const KEEP_TERMS: [RegExp, string][] = [
  [/视频工作室代码|视频工作室/g, 'Visual Studio Code'],
  [/视觉工作室代码|视觉工作室/g, 'Visual Studio Code'],
  [/VS 代码/g, 'VS Code'],
  [/GitHub/g, 'GitHub'],
  [/JavaScript/g, 'JavaScript'],
  [/TypeScript/g, 'TypeScript']
];

/** 修正译文中被直译的专有名词与多余空格 */
function postProcess(text: string): string {
  let out = text;
  for (const [re, replacement] of KEEP_TERMS) {
    out = out.replace(re, replacement);
  }
  // 中文与标点之间多余的空格（模型输出常见，如「服务器 。」）
  out = out.replace(/([\u4e00-\u9fa5\w])\s+([，。！？；：、）】」』])/g, '$1$2');
  out = out.replace(/([（【「『])\s+/g, '$1');
  // 中文与英文单词边界不需要空格的情况保留，但去掉结尾多余空格
  return out.trim();
}

/** 一次送入模型的句子数。批量前向传播比逐句调用快得多，过大则 CPU 内存占用高 */
const LOCAL_BATCH_SIZE = 8;

export interface LocalSegmentTask {
  lineIndex: number;
  text: string;
  maxTokens: number;
}

export interface LocalTranslationPlan {
  lines: string[];
  tasks: LocalSegmentTask[];
  /** 每行对应的任务下标，-1 表示空片段（原文为空，不参与翻译） */
  partIndices: number[][];
}

/**
 * 规划本地翻译：保留行结构，空行/无字母行不参与翻译。
 * 纯函数，便于离线测试批量拆分与重组的正确性。
 */
export function planLocalSegments(text: string): LocalTranslationPlan {
  const lines = text.split('\n');
  const tasks: LocalSegmentTask[] = [];
  const partIndices: number[][] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || !/[A-Za-z]/.test(line)) {
      partIndices.push([]);
      continue;
    }
    // 超长行先按句号切分，避免超出模型的最佳长度
    const segments = line.length > 400
      ? line.match(/[^.!?]+[.!?]+\s*/g) || [line]
      : [line];
    partIndices.push(segments.map(seg => {
      if (!seg.trim()) { return -1; }
      tasks.push({ lineIndex: i, text: seg, maxTokens: Math.min(256, seg.length * 3) });
      return tasks.length - 1;
    }));
  }

  return { lines, tasks, partIndices };
}

/** 把批量译文按规划重组回原来的行结构 */
export function assembleLocalLines(plan: LocalTranslationPlan, results: string[]): string {
  return plan.lines.map((line, i) => {
    const indices = plan.partIndices[i];
    if (!indices || indices.length === 0) { return line; }
    return indices.map(idx => idx < 0 ? '' : (results[idx] ?? '')).join('');
  }).join('\n');
}

/**
 * 批量翻译：把各行片段攒成批次一次性送入模型。
 * transformers.js 内部对 string[] 走真正的 batch 推理，
 * 相比逐句调用显著减少 CPU 上重复的前向传播开销。
 */
export async function translateLocally(
  modelRoot: string,
  text: string
): Promise<LocalTranslateResult> {
  const translator = await loadLocalPipeline(modelRoot);
  const plan = planLocalSegments(text);
  const results: string[] = new Array(plan.tasks.length);

  for (let start = 0; start < plan.tasks.length; start += LOCAL_BATCH_SIZE) {
    const batch = plan.tasks.slice(start, start + LOCAL_BATCH_SIZE);
    // 统一取批内最大生成长度；generate 遇到 EOS 会提前停止，不会浪费输出
    const maxTokens = Math.max(...batch.map(task => task.maxTokens));
    const outputs = await translator(batch.map(task => task.text), { max_new_tokens: maxTokens });
    batch.forEach((task, i) => {
      results[start + i] = postProcess(outputs[i]?.translation_text || task.text);
    });
  }

  return { text: assembleLocalLines(plan, results), engine: 'local' };
}

/** 释放缓存的模型实例 */
export function resetLocalPipeline(): void {
  pipelineCache = undefined;
  loadingPromise = undefined;
}
