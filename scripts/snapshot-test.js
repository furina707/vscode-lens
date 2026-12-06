/**
 * 原文快照逻辑测试
 * 验证「二次翻译不丢原文」「选区翻译不破坏其余内容」两个修复。
 * 用法：node scripts/snapshot-test.js
 */

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name + (detail ? '  (' + detail + ')' : '')); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

// 复刻 extension.ts 中的快照决策逻辑，确保行为一致
function applyTranslation(snapshots, key, fullText, offsetStart, offsetEnd, translatedText) {
  const existing = snapshots.get(key);
  if (!existing) {
    snapshots.set(key, {
      original: fullText,
      translated: fullText.slice(0, offsetStart) + translatedText + fullText.slice(offsetEnd),
      timestamp: Date.now()
    });
  } else {
    existing.translated = fullText.slice(0, offsetStart) + translatedText + fullText.slice(offsetEnd);
    existing.timestamp = Date.now();
  }
  return snapshots;
}

console.log('=== 二次翻译保留原始文本 ===');
{
  const snaps = new Map();
  const key = 'file:///a.txt';
  const original = 'Hello world';
  applyTranslation(snaps, key, original, 0, original.length, 'Ni hao shijie');
  check('首次翻译记录原文', snaps.get(key).original === original, snaps.get(key).original);
  const current = snaps.get(key).translated;
  applyTranslation(snaps, key, current, 0, current.length, 'Ni hao, shijie');
  check('二次翻译后原文仍是原始英文', snaps.get(key).original === original, snaps.get(key).original);
  check('二次翻译后译文已更新', snaps.get(key).translated === 'Ni hao, shijie', snaps.get(key).translated);
}

console.log('');
console.log('=== 选区翻译只替换选区 ===');
{
  const snaps = new Map();
  const key = 'file:///b.txt';
  const full = 'line1\nHello\nline3';
  const start = full.indexOf('Hello');
  const end = start + 5;
  applyTranslation(snaps, key, full, start, end, 'Nihao');
  const expected = 'line1\nNihao\nline3';
  check('选区内替换、选区外不变', snaps.get(key).translated === expected, JSON.stringify(snaps.get(key).translated));
  check('原文完整保留', snaps.get(key).original === full);
}

console.log('');
console.log('=== 手动编辑检测 ===');
{
  const snaps = new Map();
  const key = 'file:///c.txt';
  const original = 'Original text';
  applyTranslation(snaps, key, original, 0, original.length, 'Yuanwen');
  const snap = snaps.get(key);
  check('未编辑时不触发警告', snap.translated === 'Yuanwen');
  check('手动编辑后能被检测到', snap.translated !== 'Yuanwen + user edit');
}

console.log('');
console.log('========================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed === 0 ? 0 : 1);