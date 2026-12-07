/**
 * 发布说明缓存测试（离线）
 * 用法：node scripts/cache-test.js
 */

const path = require('path');
const os = require('os');
const fs = require('fs');
const { ReleaseNotesCache } = require(path.join(__dirname, '..', 'out', 'releaseNotesCache.js'));

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

const tmp = path.join(os.tmpdir(), 'lens-cache-test-' + Date.now());
const cache = new ReleaseNotesCache(tmp);

console.log('=== 基本读写 ===');
check('空缓存返回 undefined', cache.get('1.149.0', 'zh-CN') === undefined);
check('空缓存计数为 0', cache.count() === 0);

cache.set({ version: '1.149.0', targetLanguage: 'zh-CN', markdown: '# 内容', engine: 'google', cachedAt: Date.now() });
const hit = cache.get('1.149.0', 'zh-CN');
check('写入后可读取', !!hit);
check('内容一致', hit && hit.markdown === '# 内容', hit ? hit.markdown : '无');
check('记录引擎', hit && hit.engine === 'google');
check('计数为 1', cache.count() === 1);

console.log('');
console.log('=== 按语言隔离 ===');
check('相同版本不同语言不混淆', cache.get('1.149.0', 'en') === undefined);
cache.set({ version: '1.149.0', targetLanguage: 'en', markdown: '# Content', engine: 'bing', cachedAt: Date.now() });
check('en 已独立缓存', (cache.get('1.149.0', 'en') || {}).markdown === '# Content');
check('zh-CN 不受影响', (cache.get('1.149.0', 'zh-CN') || {}).markdown === '# 内容');
check('总计数为 2', cache.count() === 2);

console.log('');
console.log('=== 版本隔离 ===');
cache.set({ version: '1.150.0', targetLanguage: 'zh-CN', markdown: '# 新版', engine: 'google', cachedAt: Date.now() });
check('不同版本各自独立', (cache.get('1.150.0', 'zh-CN') || {}).markdown === '# 新版');
check('旧版本未被覆盖', (cache.get('1.149.0', 'zh-CN') || {}).markdown === '# 内容');

console.log('');
console.log('=== 损坏数据的容错 ===');
{
  const badFile = path.join(tmp, 'release-notes-cache', '9_999.zh-CN.json');
  fs.writeFileSync(badFile, '{ 这不是合法JSON', 'utf8');
  check('损坏缓存不抛异常', cache.get('9.999.0', 'zh-CN') === undefined);
}

console.log('');
console.log('=== 清除 ===');
const cleared = cache.clear();
check('清除返回数量', cleared > 0, String(cleared));
check('清除后为空', cache.count() === 0);
check('清除后读取失败', cache.get('1.149.0', 'zh-CN') === undefined);

fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
console.log('========================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed === 0 ? 0 : 1);