/**
 * 行结构保留测试
 * 验证多行文本翻译后行数、空行位置、顺序完全一致。
 * 用法：node scripts/lines-test.js
 */

const path = require('path');
const translator = require(path.join(__dirname, '..', 'out', 'translator.js'));

const NL = String.fromCharCode(10);
let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

async function tr(text) {
  return (await translator.translateText(text, { to: 'zh-CN', engine: 'auto' })).text;
}

async function main() {
  console.log('=== 行数完全一致 ===');
  for (const n of [3, 10, 30]) {
    const src = Array.from({ length: n }, (_, i) => 'Line number ' + (i + 1) + ' has some content.').join(NL);
    const out = await tr(src);
    const srcLines = src.split(NL).length;
    const outLines = out.split(NL).length;
    check(n + ' 行输入', outLines === srcLines, outLines + '/' + srcLines);
  }

  console.log('');
  console.log('=== 空行位置保留 ===');
  {
    const src = 'First paragraph.' + NL + NL + 'Second paragraph.' + NL + NL + NL + 'Third.';
    const out = await tr(src);
    const srcBlank = src.split(NL).map(l => l.trim() === '');
    const outBlank = out.split(NL).map(l => l.trim() === '');
    check('空行数量一致', srcBlank.length === outBlank.length, outBlank.length + '/' + srcBlank.length);
    check('空行位置一致', JSON.stringify(srcBlank) === JSON.stringify(outBlank),
      JSON.stringify(outBlank));
  }

  console.log('');
  console.log('=== 每行独立翻译（无跨行合并） ===');
  {
    const src = 'Apple.' + NL + 'Banana.' + NL + 'Cherry.';
    const out = await tr(src);
    const lines = out.split(NL);
    check('输出仍是 3 行', lines.length === 3, String(lines.length));
    check('每行都有译文', lines.every(l => l.trim().length > 0), JSON.stringify(lines));
  }

  console.log('');
  console.log('=== 混合结构（标题/列表/正文） ===');
  {
    const src = '# Overview' + NL + NL + '- First item' + NL + '- Second item' + NL + NL + 'Closing note.';
    const out = await tr(src);
    const srcLines = src.split(NL).length;
    const outLines = out.split(NL).length;
    check('结构行数不变', outLines === srcLines, outLines + '/' + srcLines);
    check('列表符号保留', out.includes('- '), '含 - 前缀');
    check('标题符号保留', out.includes('# '), '含 # 前缀');
  }

  console.log('');
  console.log('========================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error('测试异常:', e); process.exit(1); });