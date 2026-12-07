const { fetchReleaseNotes } = require('./out/releaseNotes.js');
const NL = String.fromCharCode(10);
const https = require('https');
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
    req.setTimeout(25000, () => req.destroy(new Error('timeout')));
  });
}
(async()=>{
  const notes = await fetchReleaseNotes('1.149.0');
  const body = notes.markdown.replace(/^---\n[\s\S]*?\n---\n/, '');
  const srcNl = (body.match(/\n/g) || []).length;
  console.log('全文:', body.length, '字符,', srcNl, '个换行');
  for (const size of [4000, 8000, 12000]) {
    const chunk = body.slice(0, size);
    const inNl = (chunk.match(/\n/g) || []).length;
    try {
      const t0 = Date.now();
      const j = await googleBulk(chunk, 'zh-CN');
      const joined = (j[0]||[]).map(s=>s[0]||'').join('');
      const outNl = (joined.match(/\n/g) || []).length;
      console.log(size + '字符 -> ' + (Date.now()-t0) + 'ms | 换行 ' + outNl + '/' + inNl, outNl===inNl ? 'OK':'差异' + (inNl-outNl));
    } catch(e) { console.log(size + '字符 FAIL: ' + e.message.slice(0,60)); }
  }
})();