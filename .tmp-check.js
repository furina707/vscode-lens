const fs = require('fs');
// 检查 protectSegments 与 translateText 的调用关系
const src = fs.readFileSync('src/translator.ts','utf8');
const i = src.indexOf('export async function translateText');
console.log(src.slice(i, i+1400));