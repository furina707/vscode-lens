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
