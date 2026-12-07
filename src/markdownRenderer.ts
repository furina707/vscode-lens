/**
 * 极简 Markdown 渲染器（零依赖）。
 *
 * 目的是把翻译后的发布说明渲染成可直接阅读的网页，
 * 因此只实现发布说明实际用到的语法，并优先保证结构正确、转义安全。
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 处理行内语法：粗体、斜体、行内代码、链接、图片 */
function renderInline(text: string): string {
  let out = escapeHtml(text);

  // 行内代码优先，避免其中的 * _ 被当作强调
  const codes: string[] = [];
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    const i = codes.push('<code>' + code + '</code>') - 1;
    return '\u0001' + i + '\u0001';
  });

  // 图片 ![alt](src)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, src: string) => {
    // 发布说明里的图片是相对路径（images/1_149/xxx.webp），
    // 转成官方站点绝对地址才能正常加载
    // 原文是 images/1_149/x.webp，官方站点的实际路径是 updates/1_149/x.webp
    //（assets/updates/images/... 会 404，必须去掉 images/ 前缀）
    const resolved = /^https?:\/\//i.test(src)
      ? src
      : 'https://code.visualstudio.com/assets/updates/' +
        src.replace(/^\/+/, '').replace(/^images\//, '');
    return '<img src="' + resolved + '" alt="' + alt + '" loading="lazy">';
  });

  // 链接 [text](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>');

  // 粗体 **x** / __x__
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');

  // 斜体 *x* / _x_（避开已生成的标签）
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  // 还原行内代码
  out = out.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => codes[Number(i)] ?? '');

  return out;
}

/** 渲染整篇 Markdown 为 HTML 片段 */
export function renderMarkdown(source: string): string {
  // 统一换行符，去掉发布说明里的条件编译注释
  const normalized = source.replace(/\r\n/g, '\n');
  // 去掉 YAML frontmatter（文档元数据，不属于正文）
  const body = normalized.replace(/^---\n[\s\S]*?\n---\n/, '');
  const lines = body.split('\n');
  const html: string[] = [];

  let inCodeFence = false;
  let codeLang = '';
  let codeBuffer: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let inBlockquote = false;
  let paragraph: string[] = [];
  const inComment = { value: false };

  const flushParagraph = () => {
    if (paragraph.length === 0) { return; }
    html.push('<p>' + renderInline(paragraph.join(' ')) + '</p>');
    paragraph = [];
  };
  const closeList = () => {
    if (listType) { html.push('</' + listType + '>'); listType = null; }
  };
  const closeBlockquote = () => {
    if (inBlockquote) { html.push('</blockquote>'); inBlockquote = false; }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 跨行 HTML 注释（发布说明里的 %IF % 条件块）整段跳过
    if (inComment.value) {
      if (line.includes('-->')) { inComment.value = false; }
      continue;
    }
    if (/^\s*<!--/.test(line)) {
      if (!line.includes('-->')) { inComment.value = true; }
      continue;
    }

    // 围栏代码块
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      if (inCodeFence) {
        html.push('<pre><code' + (codeLang ? ' class="language-' + codeLang + '"' : '') + '>' +
          escapeHtml(codeBuffer.join('\n')) + '</code></pre>');
        inCodeFence = false; codeBuffer = []; codeLang = '';
      } else {
        flushParagraph(); closeList(); closeBlockquote();
        inCodeFence = true; codeLang = fence[1] || '';
      }
      continue;
    }
    if (inCodeFence) { codeBuffer.push(line); continue; }

    // 空行：结束段落与引用，但保持列表打开——
    // 发布说明常在列表项之间插空行，按 CommonMark 语义它们仍属同一列表
    if (!line.trim()) {
      flushParagraph(); closeBlockquote();
      continue;
    }

    // 分隔线
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flushParagraph(); closeList(); closeBlockquote();
      html.push('<hr>');
      continue;
    }

    // 标题
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph(); closeList(); closeBlockquote();
      const level = heading[1].length;
      html.push('<h' + level + '>' + renderInline(heading[2]) + '</h' + level + '>');
      continue;
    }

    // 引用
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      flushParagraph(); closeList();
      if (!inBlockquote) { html.push('<blockquote>'); inBlockquote = true; }
      html.push('<p>' + renderInline(quote[1]) + '</p>');
      continue;
    }
    closeBlockquote();

    // 无序列表
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    if (ul) {
      flushParagraph();
      if (listType !== 'ul') { closeList(); html.push('<ul>'); listType = 'ul'; }
      html.push('<li>' + renderInline(ul[1]) + '</li>');
      continue;
    }

    // 有序列表
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) {
      flushParagraph();
      if (listType !== 'ol') { closeList(); html.push('<ol>'); listType = 'ol'; }
      html.push('<li>' + renderInline(ol[1]) + '</li>');
      continue;
    }
    closeList();

    // 普通段落
    paragraph.push(line.trim());
  }

  // 收尾
  if (inCodeFence && codeBuffer.length) {
    html.push('<pre><code>' + escapeHtml(codeBuffer.join('\n')) + '</code></pre>');
  }
  flushParagraph(); closeList(); closeBlockquote();

  return html.join('\n');
}


/**
 * 生成流式页面。
 * 首屏立刻显示指定内容（通常是原文或已缓存的译文），
 * 之后扩展通过 postMessage 逐块推送译文，实现流水式替换。
 */
export function renderStreamingPage(
  _unused: null,
  title: string,
  _blockCount: number,
  bodyHtml: string,
): string {
  const script = [
    '<script>',
    '  window.addEventListener("message", (event) => {',
    '    const msg = event.data;',
    '    if (!msg) { return; }',
    '    if (msg.type === "updateBlock") {',
    '      const el = document.getElementById("lens-block-" + msg.index);',
    '      if (el) {',
    '        el.innerHTML = msg.html;',
    '        el.classList.add("lens-fresh");',
    '        setTimeout(() => el.classList.remove("lens-fresh"), 1200);',
    '      }',
    '    } else if (msg.type === "done") {',
    '      const bar = document.getElementById("lens-status");',
    '      if (bar) {',
    '        bar.textContent = msg.text || "";',
    '        if (msg.text === "翻译完成") { setTimeout(() => bar.remove(), 2000); }',
    '      }',
    '    }',
    '  });',
    '</script>'
  ].join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
      font-size: 15px;
      line-height: 1.75;
      color: var(--vscode-editor-foreground, #d4d4d4);
      background: var(--vscode-editor-background, #1e1e1e);
      margin: 0 auto;
      padding: 32px 40px 80px;
      max-width: 860px;
    }
    h1 { font-size: 1.9em; margin: 0.6em 0 0.4em; border-bottom: 1px solid var(--vscode-panel-border, #333); padding-bottom: 0.3em; }
    h2 { font-size: 1.45em; margin: 1.6em 0 0.5em; }
    h3 { font-size: 1.2em; margin: 1.3em 0 0.4em; }
    h4, h5, h6 { font-size: 1.05em; margin: 1.1em 0 0.3em; }
    p { margin: 0.75em 0; }
    a { color: var(--vscode-textLink-foreground, #3794ff); text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { font-family: var(--vscode-editor-font-family, Consolas, monospace); font-size: 0.9em; background: var(--vscode-textCodeBlock-background, #2d2d2d); padding: 0.15em 0.4em; border-radius: 4px; }
    pre { background: var(--vscode-textCodeBlock-background, #2d2d2d); padding: 14px 16px; border-radius: 6px; overflow-x: auto; }
    pre code { background: none; padding: 0; }
    blockquote { margin: 1em 0; padding: 0.4em 1em; border-left: 3px solid var(--vscode-textBlockQuote-border, #555); color: var(--vscode-textBlockQuote-foreground, #aaa); }
    ul, ol { margin: 0.7em 0; padding-left: 1.6em; }
    li { margin: 0.35em 0; }
    img { max-width: 100%; border-radius: 6px; }
    hr { border: none; border-top: 1px solid var(--vscode-panel-border, #333); margin: 2em 0; }
    /* 译文到达时的高亮扩散效果 */
    .lens-block { transition: background-color 0.9s ease; border-radius: 6px; }
    .lens-block.lens-fresh { background-color: color-mix(in srgb, var(--vscode-textLink-foreground, #3794ff) 14%, transparent); }
    #lens-status {
      position: fixed; right: 20px; bottom: 16px;
      font-size: 12px; padding: 5px 12px; border-radius: 14px;
      background: var(--vscode-badge-background, #4d4d4d);
      color: var(--vscode-badge-foreground, #fff);
      opacity: 0.85; pointer-events: none;
    }
  </style>
</head>
<body>
${bodyHtml}
<div id="lens-status">正在翻译…</div>
${script}
</body>
</html>`;
}
/**
 * 把 Markdown 拆块并渲染成带 id 的容器，供流式替换使用。
 * 原文先以原样展示，译文到达后按 index 覆盖对应容器。
 */
export function renderBlocksWithIds(blocks: string[]): string {
  return blocks
    .map((md, i) => '<div class="lens-block" id="lens-block-' + i + '">' + renderMarkdown(md) + '</div>')
    .join('\n');
}

/** 渲染单个块的译文 HTML（用于 postMessage 推送） */
export function renderBlockHtml(markdown: string): string {
  return renderMarkdown(markdown);
}
/** 把 Markdown 包成完整的 HTML 页面，使用 VS Code 主题变量 */
export function renderMarkdownPage(markdown: string, title: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
      font-size: 15px;
      line-height: 1.75;
      color: var(--vscode-editor-foreground, #d4d4d4);
      background: var(--vscode-editor-background, #1e1e1e);
      margin: 0 auto;
      padding: 32px 40px 80px;
      max-width: 860px;
    }
    h1 { font-size: 1.9em; margin: 0.6em 0 0.4em; border-bottom: 1px solid var(--vscode-panel-border, #333); padding-bottom: 0.3em; }
    h2 { font-size: 1.45em; margin: 1.6em 0 0.5em; }
    h3 { font-size: 1.2em; margin: 1.3em 0 0.4em; }
    h4, h5, h6 { font-size: 1.05em; margin: 1.1em 0 0.3em; }
    p { margin: 0.75em 0; }
    a { color: var(--vscode-textLink-foreground, #3794ff); text-decoration: none; }
    a:hover { text-decoration: underline; }
    code {
      font-family: var(--vscode-editor-font-family, Consolas, monospace);
      font-size: 0.9em;
      background: var(--vscode-textCodeBlock-background, #2d2d2d);
      padding: 0.15em 0.4em;
      border-radius: 4px;
    }
    pre {
      background: var(--vscode-textCodeBlock-background, #2d2d2d);
      padding: 14px 16px;
      border-radius: 6px;
      overflow-x: auto;
    }
    pre code { background: none; padding: 0; }
    blockquote {
      margin: 1em 0;
      padding: 0.4em 1em;
      border-left: 3px solid var(--vscode-textBlockQuote-border, #555);
      color: var(--vscode-textBlockQuote-foreground, #aaa);
    }
    ul, ol { margin: 0.7em 0; padding-left: 1.6em; }
    li { margin: 0.35em 0; }
    img { max-width: 100%; border-radius: 6px; }
    hr { border: none; border-top: 1px solid var(--vscode-panel-border, #333); margin: 2em 0; }
  </style>
</head>
<body>
${renderMarkdown(markdown)}
</body>
</html>`;
}
