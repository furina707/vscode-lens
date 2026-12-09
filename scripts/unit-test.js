/**
 * 离线单元测试（不依赖网络）
 * 用于 CI 环境：验证纯逻辑，不受翻译服务可达性影响。
 * 用法：node scripts/unit-test.js
 */

const path = require('path');
const translator = require(path.join(__dirname, '..', 'out', 'translator.js'));
const local = require(path.join(__dirname, '..', 'out', 'localTranslator.js'));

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
  console.log('=== 本地批量推理：规划与重组（离线）===');
  {
    const src = '# Title' + NL + 'Hello world.' + NL + NL + '---' + NL + 'Second line.';
    const plan = local.planLocalSegments(src);
    check('行数不变', plan.lines.length === 5, String(plan.lines.length));
    check('空行/符号行不生成任务', plan.tasks.length === 3, String(plan.tasks.length));
    check('任务内容正确', plan.tasks[0].text === '# Title' && plan.tasks[1].text === 'Hello world.' && plan.tasks[2].text === 'Second line.');
    const out = local.assembleLocalLines(plan, ['标题', '你好', '第二行']).split(NL);
    check('重组后行数一致', out.length === 5, String(out.length));
    check('空行与符号行原样保留', out[2] === '' && out[3] === '---');
    check('译文按序落位', out[0] === '标题' && out[1] === '你好' && out[4] === '第二行');
    check('缺失结果不抛错', local.assembleLocalLines(plan, ['仅一句']).split(NL).length === 5);
  }
  {
    const long = Array.from({ length: 16 }, (_, i) => 'Sentence number ' + i + ' has content.').join(' ');
    const plan = local.planLocalSegments(long);
    check('超长行按句切分', plan.tasks.length > 1, plan.tasks.length + ' 段');
    check('切分后完整覆盖', plan.tasks.map(t => t.text).join('').replace(/\s/g, '').length > 0);
  }

  console.log('');
  console.log('========================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
})();