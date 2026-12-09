/**
 * 流式翻译分块测试（离线）
 * 用法：node scripts/stream-test.js
 */

const path = require('path');
const { splitIntoBlocks, isTranslatableBlock, packBlocksForTranslation, unpackBatchTranslation } = require(path.join(__dirname, '..', 'out', 'streamBlocks.js'));
const { renderBlocksWithIds, renderBlockHtml } = require(path.join(__dirname, '..', 'out', 'markdownRenderer.js'));

const NL = String.fromCharCode(10);
const BT = String.fromCharCode(96);
let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

console.log('=== 基本分块 ===');
{
  const md = '# Title' + NL + NL + 'Paragraph one.' + NL + NL + 'Paragraph two.';
  const blocks = splitIntoBlocks(md);
  check('按空行分成 3 块', blocks.length === 3, blocks.length + ' 块');
  check('首块是标题', blocks[0].source === '# Title', blocks[0].source);
  check('顺序保持', blocks[1].source === 'Paragraph one.');
  check('索引连续', blocks.every((b, i) => b.index === i));
}

console.log('');
console.log('=== 代码块不被切断 ===');
{
  const md = 'Before.' + NL + NL + BT+BT+BT + 'js' + NL + 'line1' + NL + NL + 'line2' + NL + BT+BT+BT + NL + NL + 'After.';
  const blocks = splitIntoBlocks(md);
  const codeBlock = blocks.find(b => b.source.includes(BT+BT+BT));
  check('代码块保持完整', !!codeBlock && codeBlock.source.includes('line1') && codeBlock.source.includes('line2'),
    codeBlock ? codeBlock.source.replace(/\n/g, '|').slice(0, 40) : '未找到');
  check('空行未切断代码块', blocks.length === 3, blocks.length + ' 块');
}

console.log('');
console.log('=== HTML 注释跨行保持 ===');
{
  const md = '<!-- %IF IN_PRODUCT %' + NL + 'hidden' + NL + '%ENDIF % -->' + NL + NL + 'Visible.';
  const blocks = splitIntoBlocks(md);
  check('注释块完整', blocks[0].source.includes('%ENDIF %'));
  check('可见内容独立成块', blocks.length === 2, blocks.length + ' 块');
}

console.log('');
console.log('=== 可翻译性判定 ===');
check('纯注释不翻译', !isTranslatableBlock('<!-- placeholder -->'));
check('普通文本要翻译', isTranslatableBlock('Hello world.'));
check('中文文本要翻译', isTranslatableBlock('这是中文。'));
check('纯符号不翻译', !isTranslatableBlock('---'));
check('含代码的块要翻译', isTranslatableBlock('Run ' + BT + 'npm i' + BT + ' now.'));

console.log('');
console.log('=== 块容器渲染 ===');
{
  const html = renderBlocksWithIds(['# A', 'Text B.']);
  check('生成带 id 容器', html.includes('id="lens-block-0"') && html.includes('id="lens-block-1"'));
  check('块内已渲染', html.includes('<h1>A</h1>'));
  check('单块渲染函数', renderBlockHtml('## T').includes('<h2>T</h2>'));
}

console.log('');
console.log('=== 批量打包 / 解包 ===');
{
  const md = '# Title' + NL + NL + 'First paragraph.' + NL + NL + 'Second paragraph.' + NL + NL + '<!-- placeholder -->';
  const blocks = splitIntoBlocks(md);
  const batches = packBlocksForTranslation(blocks, 1000);
  check('不可翻译块被跳过', batches.length === 1 && batches[0].indices.length === 3,
    JSON.stringify(batches[0] && batches[0].indices));
  check('批内含分隔符', batches[0].combined.includes('<!--LENSBATCH-->'));
  const parts = unpackBatchTranslation(batches[0].combined, 3);
  check('解包得到 3 块', parts.length === 3, String(parts.length));
  check('解包内容对应原文', parts[0] === '# Title' && parts[1] === 'First paragraph.' && parts[2] === 'Second paragraph.');
  check('分隔符已剥离', parts.every(p => !p.includes('LENSBATCH')));
  check('分隔符缺失返回空数组', unpackBatchTranslation('no separator here', 3).length === 0);
}
{
  const blocks = Array.from({ length: 10 }, (_, i) => ({ index: i, source: 'Paragraph number ' + i + ' with some content.' }));
  const batches = packBlocksForTranslation(blocks, 100);
  check('超上限时拆成多批', batches.length > 1, batches.length + ' 批');
  check('所有块都入批', batches.reduce((n, b) => n + b.indices.length, 0) === 10);
  check('每批长度受控', batches.every(b => b.combined.length <= 100),
    String(Math.max(...batches.map(b => b.combined.length))));
}

console.log('');
console.log('========================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed === 0 ? 0 : 1);