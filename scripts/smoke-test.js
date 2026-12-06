/**
 * 翻译引擎冒烟测试
 * 用法：node scripts/smoke-test.js
 * 前提：先执行 npm run compile 生成 out/translator.js
 */

const path = require('path');
const translator = require(path.join(__dirname, '..', 'out', 'translator.js'));

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : ''));
  } else {
    failed++;
    console.log('  FAIL  ' + name + (detail ? '  ' + detail : ''));
  }
}

function countNewlines(s) {
  return (s.match(/\n/g) || []).length;
}

async function main() {
  console.log('=== 语言代码规范化 ===');
  check('zh -> zh-CN', translator.normalizeLanguage('zh') === 'zh-CN');
  check('简体中文 -> zh-CN', translator.normalizeLanguage('简体中文') === 'zh-CN');
  check('EN -> en', translator.normalizeLanguage('EN') === 'en');
  check('目标语言数量', translator.TARGET_LANGUAGES.length >= 10, translator.TARGET_LANGUAGES.length + ' 种');

  // 引擎可能因网络环境不可达，因此按「至少一个引擎可用」判定，而不是硬性要求 Google
  console.log('\n=== 翻译能力（至少一个引擎可用） ===');
  try {
    const r = await translator.translateText('Hello world, this is a test.', { to: 'zh-CN', engine: 'auto' });
    check('英译中', /[\u4e00-\u9fa5]/.test(r.text), r.text + ' [via ' + r.engine + ']');
  } catch (e) { check('英译中', false, e.message.slice(0, 80)); }
  try {
    const r = await translator.translateText('今天天气很好。', { to: 'en', engine: 'auto' });
    check('中译英', /[a-zA-Z]/.test(r.text), r.text + ' [via ' + r.engine + ']');
  } catch (e) { check('中译英', false, e.message.slice(0, 80)); }

  console.log('\n=== 双语翻译（Bing） ===');
  try {
    const r = await translator.translateText('Hello world, this is a test.', { to: 'zh-CN', engine: 'bing' });
    check('英译中', /[\u4e00-\u9fa5]/.test(r.text), r.text);
  } catch (e) { check('英译中', false, e.message.slice(0, 80)); }

  console.log('\n=== 结构保留 ===');
  const md = '# Title\n\n- item one\n- item two\n\nParagraph text.';
  try {
    const r = await translator.translateText(md, { to: 'zh-CN' });
    check('Markdown 换行保留', countNewlines(r.text) === countNewlines(md),
      countNewlines(r.text) + '/' + countNewlines(md));
  } catch (e) { check('Markdown 换行保留', false, e.message.slice(0, 80)); }

  console.log('\n=== 边界情况 ===');
  try {
    const r = await translator.translateText('   ', { to: 'zh-CN' });
    check('空白文本原样返回', r.text === '   ');
  } catch (e) { check('空白文本原样返回', false, e.message.slice(0, 80)); }
  try {
    await translator.translateText('你好', { to: 'zh-CN', from: 'zh-CN' });
    check('同语言拒绝', false, '未抛出错误');
  } catch (e) {
    check('同语言拒绝', /相同/.test(e.message));
  }

  console.log('\n========================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error('测试异常:', e); process.exit(1); });