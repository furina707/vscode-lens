/**
 * Markdown 渲染器测试（离线）
 * 用法：node scripts/render-test.js
 */

const path = require('path');
const { renderMarkdown, renderMarkdownPage } = require(path.join(__dirname, '..', 'out', 'markdownRenderer.js'));

const NL = String.fromCharCode(10);
let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

console.log('=== 块级元素 ===');
check('一级标题', renderMarkdown('# Title').includes('<h1>Title</h1>'));
check('二级标题', renderMarkdown('## Sub').includes('<h2>Sub</h2>'));
check('六级标题', renderMarkdown('###### Deep').includes('<h6>Deep</h6>'));
check('段落', renderMarkdown('Plain text.').includes('<p>Plain text.</p>'));
check('分隔线', renderMarkdown('---').includes('<hr>'));
check('引用', renderMarkdown('> Quote').includes('<blockquote>'));

console.log('');
console.log('=== 列表 ===');
{
  const ul = renderMarkdown('* one' + NL + '* two');
  check('无序列表合并', (ul.match(/<ul>/g) || []).length === 1, (ul.match(/<ul>/g) || []).length + ' 个 ul');
  check('列表项数量', (ul.match(/<li>/g) || []).length === 2);
  const ol = renderMarkdown('1. first' + NL + '2. second');
  check('有序列表', ol.includes('<ol>') && (ol.match(/<li>/g) || []).length === 2);
  const spaced = renderMarkdown('* a' + NL + NL + '* b' + NL + NL + '* c');
  check('空行分隔仍属同一列表', (spaced.match(/<ul>/g) || []).length === 1, (spaced.match(/<ul>/g) || []).length + ' 个 ul');
}

console.log('');
console.log('=== 行内元素 ===');
check('链接', renderMarkdown('[text](https://a.com)').includes('<a href="https://a.com"'));
check('图片渲染', /<img src="[^"]*a\.png" alt="alt"/.test(renderMarkdown('![alt](a.png)')));
check('粗体', renderMarkdown('**bold**').includes('<strong>bold</strong>'));
check('行内代码', renderMarkdown('`code`').includes('<code>code</code>'));

console.log('');
console.log('=== 代码块与转义 ===');
{
  const code = renderMarkdown('```js' + NL + 'const a = 1 < 2;' + NL + '```');
  check('代码块标签', code.includes('<pre><code'));
  check('语言标记', code.includes('language-js'));
  check('尖括号转义', code.includes('1 &lt; 2'), '防止 HTML 注入');
  check('代码内 Markdown 不解析', renderMarkdown('```' + NL + '**not bold**' + NL + '```').includes('**not bold**'));
}

console.log('');
console.log('=== 发布说明特有语法 ===');
{
  const fm = '---' + NL + 'Order: 159' + NL + '---' + NL + '# Title';
  check('frontmatter 隐藏', !renderMarkdown(fm).includes('Order: 159'));
  const cmt = '<!-- %IF IN_PRODUCT %' + NL + 'secret' + NL + '%ENDIF % -->' + NL + 'Visible.';
  const out = renderMarkdown(cmt);
  check('条件注释隐藏', !out.includes('secret'));
  check('可见内容保留', out.includes('Visible.'));
  check('单行注释隐藏', !renderMarkdown('<!-- one line -->' + NL + 'Text.').includes('one line'));
}

console.log('');
console.log('=== 完整页面 ===');

console.log('');
console.log('=== 图片路径解析 ===');
{
  const rel = renderMarkdown('![shot](images/1_149/a.webp)');
  check('相对路径转为绝对', rel.includes('https://code.visualstudio.com/assets/updates/1_149/a.webp'),
    (rel.match(/src="([^"]+)"/) || [])[1]);
  check('去掉 images/ 前缀', !rel.includes('/updates/images/'));
  const abs = renderMarkdown('![shot](https://example.com/a.png)');
  check('绝对路径原样保留', abs.includes('src="https://example.com/a.png"'));
}
{
  const page = renderMarkdownPage('# Hi', 'Title');
  check('HTML 文档结构', page.startsWith('<!DOCTYPE html>'));
  check('含 charset', page.includes('charset="UTF-8"'));
  check('使用 VS Code 主题变量', page.includes('--vscode-editor-background'));
  check('标题转义', renderMarkdownPage('# Hi', '<script>').includes('&lt;script&gt;'));
}

console.log('');
console.log('========================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed === 0 ? 0 : 1);
