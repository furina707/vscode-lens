/**
 * 代码保护测试
 * 验证代码块、行内代码、URL、模板变量在翻译后保持不变。
 * 用法：node scripts/protect-test.js
 */

const path = require('path');
const translator = require(path.join(__dirname, '..', 'out', 'translator.js'));

const NL = String.fromCharCode(10);
const BT = String.fromCharCode(96);
const FENCE = BT + BT + BT;

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

async function translate(text) {
  return (await translator.translateText(text, { to: 'zh-CN', engine: 'auto' })).text;
}

async function main() {
  console.log('=== 围栏代码块保持原样 ===');
  const code = FENCE + 'bash' + NL + 'npm install vscode-lens' + NL + 'code --install-extension foo' + NL + FENCE;
  {
    const out = await translate('## Install' + NL + NL + code + NL + NL + 'Then restart.');
    check('代码内容未被翻译', out.includes('npm install vscode-lens'), 'npm install 保留');
    check('命令未被翻译', out.includes('code --install-extension foo'));
    check('围栏标记保留', out.includes(FENCE));
    check('自然语言已翻译', /[\u4e00-\u9fa5]/.test(out));
  }

  console.log('');
  console.log('=== 行内代码保持原样 ===');
  {
    const out = await translate('Call ' + BT + 'getExtension()' + BT + ' to load the plugin.');
    check('函数名保留', out.includes(BT + 'getExtension()' + BT), out);
  }

  console.log('');
  console.log('=== URL 保持原样 ===');
  {
    const url = 'https://marketplace.visualstudio.com/items';
    const out = await translate('See ' + url + ' for details.');
    check('URL 完整保留', out.includes(url));
  }

  console.log('');
  console.log('=== 模板变量保持原样 ===');
  {
    const out = await translate('Hello ${userName}, your balance is ${balance}.');
    check('${userName} 保留', out.includes('${userName}'));
    check('${balance} 保留', out.includes('${balance}'));
  }

  console.log('');
  console.log('=== HTML 标签保持原样 ===');
  {
    const out = await translate('Click <button class="primary">Submit</button> to continue.');
    check('标签属性保留', out.includes('<button class="primary">'), out.slice(0, 60));
    check('闭合标签保留', out.includes('</button>'));
  }

  console.log('');
  console.log('=== 纯文本不受影响 ===');
  {
    const out = await translate('Returns the absolute path of the file, or null if it does not exist.');
    check('普通文本正常翻译', /[\u4e00-\u9fa5]/.test(out), out.slice(0, 40));
    check('无占位符残留', !out.includes('LENSPH'));
  }

  console.log('');
  console.log('=== YAML frontmatter 保持原样 ===');
  {
    const fm = '---' + NL + 'Order: 159' + NL + 'ProductEdition: Stable' + NL + '---' + NL + 'Body text here.';
    const out = await translate(fm);
    check('frontmatter 未翻译', out.includes('ProductEdition: Stable'), out.split(NL)[2]);
    check('正文仍翻译', /[\u4e00-\u9fa5]/.test(out));
  }

  console.log('');
  console.log('=== 产品名不直译 ===');
  {
    const out = await translate('Visual Studio Code is a code editor.');
    check('保留 Visual Studio Code', out.includes('Visual Studio Code'), out);
    check('不出现「代码」直译', !out.includes('Visual Studio 代码'));
  }

  console.log('');
  console.log('=== 占位符不泄漏 ===');
  {
    // 长行含图片/链接时，分块可能切断占位符；此处确保最终输出无残片
    const longLine = 'See [docs](https://example.com/a) and ![shot](img/x.webp) for details. '.repeat(120);
    const out = await translate(longLine);
    check('无 LENSPH 残留', !/LENSPH/i.test(out));
    check('保留了链接地址', out.includes('https://example.com/a') || out.includes('example.com'));
  }

  console.log('');
  console.log('========================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error('测试异常:', e); process.exit(1); });
