/**
 * 流式翻译支持：把 Markdown 拆成可独立渲染的段落块，
 * 逐块翻译并推送给 Webview，实现「先看原文、译文如流水般替换」。
 */

/** 一个可独立翻译与渲染的段落块 */
export interface DocBlock {
  /** 块在文档中的序号 */
  index: number;
  /** 原始 Markdown */
  source: string;
}

/**
 * 把 Markdown 拆成段落块。
 * 以空行分隔，但保持围栏代码块与 HTML 注释内部不被切断。
 * 这类块可独立渲染，拼接后与整篇渲染结果基本一致。
 */
export function splitIntoBlocks(markdown: string): DocBlock[] {
  const text = markdown.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  let inComment = false;

  const flush = () => {
    if (current.length) {
      blocks.push(current.join('\n'));
      current = [];
    }
  };

  for (const line of lines) {
    // 围栏代码块内部不切分
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      current.push(line);
      continue;
    }
    if (inFence) { current.push(line); continue; }

    // HTML 注释跨行时也不切分
    if (inComment) {
      current.push(line);
      if (line.includes('-->')) { inComment = false; }
      continue;
    }
    if (/^\s*<!--/.test(line) && !line.includes('-->')) {
      inComment = true;
      current.push(line);
      continue;
    }

    // 空行作为块边界
    if (!line.trim()) { flush(); continue; }

    current.push(line);
  }
  flush();

  // 过滤掉只有注释/占位符的空块，避免无意义请求
  return blocks
    .map((source, index) => ({ index, source }))
    .filter(b => b.source.trim().length > 0);
}

/** 判断某块是否值得翻译（纯 HTML 注释或占位符无需发送） */
export function isTranslatableBlock(source: string): boolean {
  const stripped = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .trim();
  return stripped.length > 0 && /[a-zA-Z\u4e00-\u9fa5]/.test(stripped);
}

/**
 * 批量翻译：把多个小块合并成接近免费接口单请求上限的大块。
 *
 * 发布说明常有上百个段落块，逐块翻译会产生上百次 HTTPS 请求，
 * 绝大部分时间耗在往返延迟上。这里把多块塞进一次请求，
 * 请求数降到原来的 1/10 左右，同时仍可按块流式推送译文。
 *
 * 分隔符用 HTML 注释：translator.ts 的 protectSegments 会把注释
 * 替换成占位符并在译文中原样还原，因此不会被翻译引擎改写。
 */
const BATCH_SEPARATOR = '<!--LENSBATCH-->';

export interface TranslationBatch {
  /** 包含的块索引（对应 DocBlock.index） */
  indices: number[];
  /** 拼接后的待翻译文本 */
  combined: string;
}

export function packBlocksForTranslation(blocks: DocBlock[], maxChars = 6000): TranslationBatch[] {
  const batches: TranslationBatch[] = [];
  let indices: number[] = [];
  let parts: string[] = [];
  let length = 0;

  const flush = () => {
    if (!parts.length) { return; }
    batches.push({ indices: indices.slice(), combined: parts.join('\n') });
    indices = [];
    parts = [];
    length = 0;
  };

  for (const block of blocks) {
    if (!isTranslatableBlock(block.source)) { continue; }
    const needsSeparator = parts.length > 0;
    const piece = (needsSeparator ? BATCH_SEPARATOR + '\n' : '') + block.source;
    // 超上限时先封口当前批；单块本身超限则单独成批，由翻译层再切分
    if (needsSeparator && length + piece.length > maxChars) { flush(); }
    const appended = (parts.length > 0 ? BATCH_SEPARATOR + '\n' : '') + block.source;
    parts.push(appended);
    indices.push(block.index);
    length += appended.length + 1;
  }
  flush();
  return batches;
}

/** 按分隔符把批量译文拆回各块；分隔符丢失时返回空数组，由调用方兜底 */
export function unpackBatchTranslation(translated: string, expected: number): string[] {
  const parts = translated.split(BATCH_SEPARATOR);
  if (parts.length < expected) { return []; }
  return parts.slice(0, expected).map(part => part.replace(/^\n+|\n+$/g, ''));
}
