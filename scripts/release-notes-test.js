/**
 * VS Code 发布说明测试
 * 验证版本号解析与 Markdown 拉取（需要网络）。
 * 用法：node scripts/release-notes-test.js
 */

const path = require('path');
const { fetchReleaseNotes, toFileVersion } = require(path.join(__dirname, '..', 'out', 'releaseNotes.js'));

const NL = String.fromCharCode(10);
let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

async function main() {
  console.log('=== 版本号规范化（离线）===');
  check('1.149.0 -> 1_149', toFileVersion('1.149.0') === '1_149', toFileVersion('1.149.0'));
  check('v1.149 -> 1_149', toFileVersion('v1.149') === '1_149', toFileVersion('v1.149'));
  check('1.148.2 -> 1_148', toFileVersion('1.148.2') === '1_148', toFileVersion('1.148.2'));
  check('非法版本返回空', toFileVersion('abc') === '', JSON.stringify(toFileVersion('abc')));

  console.log('');
  console.log('=== 拉取发布说明（需要网络）===');
  try {
    const notes = await fetchReleaseNotes('1.149.0');
    check('返回版本号', typeof notes.version === 'string' && notes.version.length > 0, notes.version);
    check('Markdown 非空', notes.markdown.length > 1000, notes.markdown.length + ' 字节');
    check('含一级标题', /^# Visual Studio Code/m.test(notes.markdown));
    check('含发布日期', /Release date/i.test(notes.markdown));
    check('来源为 raw.githubusercontent', notes.sourceUrl.includes('raw.githubusercontent.com'), notes.sourceUrl.slice(0, 50));
    check('无 frontmatter 外泄（有 ProductEdition）', notes.markdown.includes('ProductEdition'));
  } catch (e) {
    check('拉取发布说明', false, e.message.slice(0, 80));
  }

  console.log('');
  console.log('=== 未发布的小版本应回退到上一期 ===');
  // 1.149.x 之上若尚无文档，应回退到最近的可用版本（同一大版本内向前探测）
  try {
    const notes = await fetchReleaseNotes('1.160.0');
    check('回退提示', notes.version.includes('回退'), notes.version);
    check('仍有内容', notes.markdown.length > 1000, notes.markdown.length + ' 字节');
  } catch (e) {
    check('回退行为', false, e.message.slice(0, 80));
  }

  console.log('');
  console.log('========================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error('测试异常:', e); process.exit(1); });
