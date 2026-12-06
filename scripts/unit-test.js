/**
 * 离线单元测试（不依赖网络）
 * 用于 CI 环境：验证纯逻辑，不受翻译服务可达性影响。
 * 用法：node scripts/unit-test.js
 */

const path = require('path');
const translator = require(path.join(__dirname, '..', 'out', 'translator.js'));

const NL = String.fromCharCode(10);
const BT = String.fromCharCode(96);
let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

console.log('=== 模块导出完整 ===');
check('TARGET_LANGUAGES 存在', Array.isArray(translator.TARGET_LANGUAGES));
check('normalizeLanguage 存在', typeof translator.normalizeLanguage === 'function');
check('translateText 存在', typeof translator.translateText === 'function');
check('目标语言不少于 10 种', translator.TARGET_LANGUAGES.length >= 10, translator.TARGET_LANGUAGES.length + ' 种');

console.log('');
console.log('=== 语言代码规范化 ===');
check('zh -> zh-CN', translator.normalizeLanguage('zh') === 'zh-CN');
check('中文 -> zh-CN', translator.normalizeLanguage('中文') === 'zh-CN');
check('简体中文 -> zh-CN', translator.normalizeLanguage('简体中文') === 'zh-CN');
check('zh-TW 保持', translator.normalizeLanguage('zh-TW') === 'zh-TW');
check('EN 大小写归一', translator.normalizeLanguage('EN') === 'en');
check('英语 -> en', translator.normalizeLanguage('英语') === 'en');
check('auto 保持', translator.normalizeLanguage('auto') === 'auto');
check('未知代码原样返回', translator.normalizeLanguage('xx') === 'xx');

console.log('');
console.log('=== 同语言拒绝（无网络）===');
(async () => {
  try {
    await translator.translateText('hello', { to: 'en', from: 'en' });
    check('同语言应抛错', false, '未抛出');
  } catch (e) {
    check('同语言拒绝', /相同/.test(e.message), e.message.slice(0, 40));
  }

  // 空白文本应原样返回，不发请求
  try {
    const r = await translator.translateText('   ', { to: 'zh-CN' });
    check('空白文本原样返回', r.text === '   ');
  } catch (e) {
    check('空白文本原样返回', false, e.message.slice(0, 40));
  }

  console.log('');
  console.log('========================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
})();