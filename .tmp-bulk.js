const { fetchReleaseNotes } = require('./out/releaseNotes.js');
const NL = String.fromCharCode(10);
const https = require('https');

// 直接测试：整段发送给 Google，看换行是否保留
function googleBulk(text, tl){
  return new Promise((res, rej) => {
    const u = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' + tl + '&dt=t&q=' + encodeURIComponent(text);
    const req = https.get(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0' } }, r => {
      let d = ''; r.setEncoding('utf8');
      r.on('data', c => d += c);
      r.on('end', () => {
        if (r.statusCode !== 200) { rej(new Error('HTTP ' + r.statusCode)); return; }
        try { res(JSON.parse(d)); } catch(e) { rej(e); }
      });
    });
    req.on('error', rej);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
  });
}

(async()=>{
  const notes = await fetchReleaseNotes('1.149.0');
  const body = notes.markdown.replace(/^---\n[\s\S]*?\n---\n/, '');
  const lines = body.split(NL);
  console.log('总行数:', lines.length, '| 字符数:', body.length);
  
  // 取 40 行测试
  const sample = lines.slice(0, 40).join(NL);
  const srcNl = (sample.match(/\n/g) || []).length;
  console.log('测试样本:', sample.length, '字符,', srcNl + 1, '行');

  const t0 = Date.now();
  const j = await googleBulk(sample, 'zh-CN');
  const elapsed = Date.now() - t0;
  
  const segments = j[0] || [];
  console.log('返回段数:', segments.length, '| 耗时:', elapsed + 'ms');
  const joined = segments.map(s => s[0] || '').join('');
  const outNl = (joined.match(/\n/g) || []).length;
  console.log('译文换行:', outNl, '/', srcNl, outNl === srcNl ? 'OK' : '不一致');
  console.log('');
  console.log('=== 译文前 200 字符 ===');
  console.log(joined.slice(0, 200));
})();