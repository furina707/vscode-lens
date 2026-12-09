/**
 * 免费翻译服务 — 浏览器式匿名接口，无需 API Key。
 *
 * 引擎：
 *  - Google：translate.googleapis.com/translate_a/single?client=gtx（网页翻译接口）
 *  - Bing / Microsoft Edge：api-edge.cognitive.microsofttranslator.com
 *    先用 edge.microsoft.com/translate/auth 获取匿名 Bearer Token，再调用翻译接口。
 *
 * 两个接口都是非官方免费端点，可能受地区/频率限制；遇到失败时会自动互相回退。
 */

import * as https from 'https';
import { URL } from 'url';

export type TranslateEngine = 'google' | 'bing' | 'auto';

export interface TranslateOptions {
  /** 源语言，auto 表示自动检测 */
  from?: string;
  /** 目标语言 */
  to: string;
  /** 优先使用的引擎；auto 表示 Google 失败后回退 Bing */
  engine?: TranslateEngine;
  /** 单次请求超时（毫秒） */
  timeoutMs?: number;
}

export interface TranslateResult {
  text: string;
  engine: Exclude<TranslateEngine, 'auto'>;
  detectedSource?: string;
}

interface Segment {
  translated: string;
  detected?: string;
}

interface TranslationItem {
  translations?: { text?: string }[];
  detectedLanguage?: { language?: string };
}

const DEFAULT_TIMEOUT = 15000;
/**
 * 整块翻译时的并发请求数。
 * 免费接口对突发并发敏感，实测并发 2 比 4 更稳定（不易被限流），
 * 而块数已因 8000 字符分块降到个位数，串行/低并发速度足够。
 */
const TRANSLATE_CONCURRENCY = 2;
/**
 * 每块最大字符数。实测 Google 接口在 8000 字符内稳定，
 * 超过约 12000 会返回 HTTP 400，这里取安全值。
 */
const BULK_CHUNK_CHARS = 8000;
/** 免费接口单次请求文本上限，留出 URL 编码余量 */
const MAX_CHUNK_CHARS = 1800;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** 常见目标语言的中文名，用于配置界面 */
export const TARGET_LANGUAGES: { code: string; label: string }[] = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁体中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
  { code: 'es', label: '西班牙语' },
  { code: 'ru', label: '俄语' },
  { code: 'it', label: '意大利语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'ar', label: '阿拉伯语' }
];

/** 把用户可读的语言名或代码规范化成接口代码 */
export function normalizeLanguage(lang: string): string {
  const map: Record<string, string> = {
    'auto': 'auto', '自动检测': 'auto',
    'zh-cn': 'zh-CN', 'zh': 'zh-CN', '中文': 'zh-CN', '简体中文': 'zh-CN',
    'zh-tw': 'zh-TW', '繁体中文': 'zh-TW',
    'en': 'en', '英语': 'en', 'english': 'en',
    'ja': 'ja', '日语': 'ja', 'japanese': 'ja',
    'ko': 'ko', '韩语': 'ko', 'korean': 'ko',
    'fr': 'fr', '法语': 'fr', 'french': 'fr',
    'de': 'de', '德语': 'de', 'german': 'de',
    'es': 'es', '西班牙语': 'es', 'spanish': 'es',
    'ru': 'ru', '俄语': 'ru', 'russian': 'ru'
  };
  return map[lang.toLowerCase()] || lang;
}

/** Bing / Edge 接口使用的语言代码（BFF 用 zh-Hans 而非 zh-CN） */
function toBingLang(code: string): string {
  const lower = code.toLowerCase();
  if (lower === 'zh-cn' || lower === 'zh') { return 'zh-Hans'; }
  if (lower === 'zh-tw') { return 'zh-Hant'; }
  return code;
}

/**
 * 需要原样保留、不参与翻译的片段类型：
 *  - Markdown 围栏代码块 ```...```
 *  - HTML 标签 <...>
 *  - 模板占位符 ${...} / {{...}} / %s / %d
 *  - URL
 */
const PROTECT_PATTERNS: { name: string; re: RegExp }[] = [
  // 顺序很重要：先保护「更大的结构」，再保护其中更小的元素。
  // 否则小元素先被占位符替换，大结构的正则就匹配不到了。
  // YAML frontmatter：文档元数据（版本号、日期等）翻译后会失效，整体保留
  { name: 'frontmatter', re: /^---\n[\s\S]*?\n---\n/ },
  { name: 'fence', re: /```[\s\S]*?```/g },
  // HTML 块注释：发布说明里的 %IF % 条件标记必须原样保留，否则渲染会坏掉
  { name: 'htmlComment', re: /<!--[\s\S]*?-->/g },
  // Markdown 图片整体保留（alt 与地址都不翻译，alt 已由渲染器处理）
  { name: 'mdImage', re: /!\[[^\]]*\]\([^)]*\)/g },
  { name: 'inlineCode', re: /`[^`\n]+`/g },
  { name: 'htmlTag', re: /<\/?[a-zA-Z][^>]*>/g },
  // 产品名与技术术语：直译会变成「Visual Studio 代码」，保留原文更专业
  { name: 'productName', re: /Visual Studio Code|Visual Studio|VS Code|GitHub|JavaScript|TypeScript|Node\.js/g },
  // 行首 Markdown 标记（# 标题 / > 引用 / - * + 列表）：
  // 翻译引擎会把 # 转成全角 ＃，导致标题失效，必须原样保护
  { name: 'mdLinePrefix', re: /^(?:#{1,6}|>|[-*+])(?= )/gm },
  // Markdown 链接只保留「地址」部分，方括号内的显示文字仍需翻译
  { name: 'mdLinkTarget', re: /\]\([^)]*\)/g },
  { name: 'template', re: /\$\{[^}]*\}|\{\{[^}]*\}\}/g },
  { name: 'printf', re: /%[sdfx@]/g },
  { name: 'url', re: /https?:\/\/[^\s<>"')\]]+/g }
];

/**
 * 占位符标记。
 * 注意两点（均为实测结论）：
 *  1. 不能用空字节等控制字符，会被翻译服务传输层剥掉；
 *  2. 不能是纯字母数字（如 PH0），翻译引擎会把它当词翻译成「PH值」。
 * 用双下划线包裹可稳定保留：__LENSPH0__
 */
const PH_OPEN = '__LENSPH';
const PH_CLOSE = '__';

/**
 * 把不应翻译的片段替换成占位符，避免代码/链接/模板变量被翻译破坏。
 * 返回替换后的文本与还原函数。
 */
function protectSegments(text: string): { text: string; restore: (s: string) => string } {
  const saved: string[] = [];
  let working = text;
  for (const { re } of PROTECT_PATTERNS) {
    working = working.replace(re, (match) => {
      const index = saved.push(match) - 1;
      return PH_OPEN + index + PH_CLOSE;
    });
  }
  const restore = (translated: string): string => {
    let out = translated.replace(/__LENSPH(\d+)__/g, (_m, i) => saved[Number(i)] ?? '');
    // 兜底：若占位符被翻译引擎拆散/改写，残片会变成可见乱码，直接清掉
    out = out.replace(/__?LENSP?H?\d*_*/g, '');
    return out;
  };
  return { text: working, restore };
}
/** 把文本按段落/换行切成适合免费接口的分块，尽量不切断行 */
function chunkText(text: string, maxChars: number = MAX_CHUNK_CHARS): string[] {
  if (text.length <= maxChars) { return [text]; }
  const chunks: string[] = [];
  let current = '';
  // 优先在换行处切分，避免破坏 Markdown/代码结构
  const lines = text.split('\n');
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const suffix = lineIndex < lines.length - 1 ? '\n' : '';
    const piece = line + suffix;
    if (piece.length > maxChars) {
      // 单行超长时按长度硬切（保留行尾换行到最后一个片段）
      if (current) { chunks.push(current); current = ''; }
      let rest = piece;
      while (rest.length > maxChars) {
        // 不要切断占位符（同 splitBlocks）
        let cut = maxChars;
        const phStart = rest.lastIndexOf(PH_OPEN, maxChars);
        if (phStart >= 0) {
          const phEnd = rest.indexOf(PH_CLOSE, phStart + PH_OPEN.length);
          if (phEnd >= maxChars) { cut = phStart; }
        }
        if (cut <= 0) { cut = maxChars; }
        chunks.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      current = rest;
    } else if (current.length + piece.length > maxChars && current.length > 0) {
      chunks.push(current);
      current = piece;
    } else {
      current += piece;
    }
  }
  if (current) { chunks.push(current); }
  return chunks;
}

/**
 * 按行翻译并保证行结构完全对齐。
 * 翻译引擎可能合并短行或以不同方式断行，直接整体翻译会丢失换行。
 * 这里按行独立处理：空行原样保留，非空行逐行翻译，最后拼回相同行数。
 */
/**
 * 把长文本切成若干块，每块不超过 maxChars，且尽量落在换行处。
 * 整块翻译（浏览器同款做法）比逐行请求快一个数量级。
 */
function splitBlocks(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) { return [text]; }
  const blocks: string[] = [];
  const lines = text.split('\n');
  let current = '';
  for (let i = 0; i < lines.length; i++) {
    const piece = lines[i] + (i < lines.length - 1 ? '\n' : '');
    if (piece.length > maxChars) {
      // 单行超长：先清空当前块，再按字符硬切
      if (current) { blocks.push(current); current = ''; }
      let rest = piece;
      while (rest.length > maxChars) {
        // 不要把占位符 __LENSPHn__ 切断，否则还原会失败并泄漏成乱码
        let cut = maxChars;
        const phStart = rest.lastIndexOf(PH_OPEN, maxChars);
        if (phStart >= 0) {
          const phEnd = rest.indexOf(PH_CLOSE, phStart + PH_OPEN.length);
          // 占位符跨越切点：把切点前移到占位符开始处
          if (phEnd >= maxChars) { cut = phStart; }
        }
        if (cut <= 0) { cut = maxChars; }
        blocks.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      current = rest;
    } else if (current.length + piece.length > maxChars) {
      blocks.push(current);
      current = piece;
    } else {
      current += piece;
    }
  }
  if (current) { blocks.push(current); }
  return blocks;
}

/**
 * 整块并发翻译，尽量保留换行结构。
 * 相比逐行翻译，请求数从「行数」降到「块数」，速度提升一个数量级。
 */
async function translateLinesAligned(
  text: string,
  translateChunk: (chunk: string) => Promise<string>
): Promise<string> {
  const blocks = splitBlocks(text, BULK_CHUNK_CHARS);

  const results: string[] = new Array(blocks.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < blocks.length) {
      const index = cursor++;
      results[index] = await translateChunk(blocks[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(TRANSLATE_CONCURRENCY, blocks.length) }, () => worker())
  );

  return results.join('');
}
/** 统一的 HTTPS 请求辅助，返回状态码与响应体 */
function request(
  url: string,
  method: 'GET' | 'POST' = 'GET',
  headers: Record<string, string> = {},
  body?: string,
  timeoutMs: number = DEFAULT_TIMEOUT
): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(
      target,
      {
        method,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': '*/*',
          ...headers
        }
      },
      (res: import('http').IncomingMessage) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          data += chunk;
          // 防止响应过大撑爆内存
          if (data.length > 5 * 1024 * 1024) { req.destroy(new Error('响应体过大')); }
        });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: data, headers: res.headers }));
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时，请检查网络或代理设置')));
    if (body) { req.write(body, 'utf8'); }
    req.end();
  });
}

/**
 * 修正换行数差异。
 * 整块翻译时引擎偶尔会合并相邻空行（把 \n\n\n 压缩成 \n\n），
 * 导致 Markdown 结构轻微漂移；这里把丢失的换行补回，保证行数一致。
 */
function alignLineCount(source: string, translated: string): string {
  const srcLines = source.split('\n').length;
  const outLines = translated.split('\n').length;
  if (outLines >= srcLines) { return translated; }

  // 逐行比对，在「译文行数偏少」的位置补空行
  const src = source.split('\n');
  const out = translated.split('\n');
  const fixed: string[] = [];
  let oi = 0;
  for (let si = 0; si < src.length; si++) {
    const srcBlank = !src[si].trim();
    if (srcBlank) {
      // 原文这里是空行：译文当前位置如果不是空行或已越界，补一个空行
      if (oi >= out.length || out[oi].trim()) {
        fixed.push('');
      } else {
        fixed.push(out[oi]);
        oi++;
      }
      continue;
    }
    if (oi < out.length) {
      fixed.push(out[oi]);
      oi++;
    }
  }
  // 若仍有剩余译文行，追加回去，避免丢内容
  while (oi < out.length) { fixed.push(out[oi++]); }

  return fixed.join('\n');
}

/**
 * 翻译整段文本，逐行对齐以完整保留换行结构。
 * 返回拼接后的译文与检测到的源语言。
 */
async function translateSegments(
  text: string,
  translateChunk: (chunk: string) => Promise<Segment[]>,
  maxChars: number
): Promise<{ text: string; detectedSource?: string }> {
  let detectedSource: string | undefined;

  // 包装：单行/单块翻译，顺带捕获检测到的语言
  const translateOne = async (piece: string): Promise<string> => {
    const segments = await translateChunk(piece);
    const detected = segments.find(s => s.detected)?.detected;
    if (detected) { detectedSource = detected; }
    return segments.map(s => s.translated).join('');
  };

  // 多行文本按块翻译（浏览器同款做法，比逐行快一个数量级）
  if (text.includes('\n')) {
    const translated = await translateLinesAligned(text, translateOne);
    return { text: alignLineCount(text, translated), detectedSource };
  }

  // 单行超长文本仍按字符分块
  if (text.length > maxChars) {
    const chunks = chunkText(text, maxChars);
    let merged = '';
    for (const chunk of chunks) { merged += await translateOne(chunk); }
    return { text: merged, detectedSource };
  }

  return { text: await translateOne(text), detectedSource };
}

/** Google 免费翻译接口：返回分段译文数组 */
async function googleTranslate(text: string, options: TranslateOptions): Promise<{ text: string; detectedSource?: string }> {
  return translateSegments(text, async (chunk) => {
    const url = new URL('https://translate.googleapis.com/translate_a/single');
    url.searchParams.set('client', 'gtx');
    url.searchParams.set('sl', normalizeLanguage(options.from || 'auto'));
    url.searchParams.set('tl', normalizeLanguage(options.to));
    url.searchParams.set('dt', 't');
    url.searchParams.set('q', chunk);

    const res = await request(url.toString(), 'GET', {}, undefined, options.timeoutMs);
    if (res.status === 302 || res.status === 429) {
      throw new Error('Google 翻译请求被限流（HTTP ' + res.status + '），请稍后重试或切换引擎');
    }
    if (res.status !== 200) {
      throw new Error(`Google 翻译请求失败 (HTTP ${res.status})`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body) as unknown;
    } catch {
      throw new Error('Google 翻译返回了无法解析的响应');
    }
    if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) {
      throw new Error('Google 翻译响应格式异常');
    }
    const segments: Segment[] = (parsed[0] as unknown[]).map((item: unknown) => ({
      translated: (item as string[])[0] || ''
    }));
    if (typeof (parsed as unknown[])[2] === 'string') {
      segments.push({ translated: '', detected: (parsed as string[])[2] });
    }
    return segments;
  }, MAX_CHUNK_CHARS);
}

/** Bing 网页翻译的会话凭据：cookie + IG + 防滥用 token，三者缺一不可 */
let bingAuthCache: { key: string; token: string; ig: string; cookie: string; expiresAt: number } | undefined;

/**
 * 获取 Bing 网页翻译凭据。
 * 页面内嵌 params_AbusePreventionHelper = [时间戳, 密钥, 有效期毫秒]。
 */
async function getBingAuth(timeoutMs: number): Promise<{ key: string; token: string; ig: string; cookie: string }> {
  if (bingAuthCache && Date.now() < bingAuthCache.expiresAt) {
    return bingAuthCache;
  }
  const res = await request('https://cn.bing.com/translator', 'GET', {}, undefined, timeoutMs);
  if (res.status !== 200) {
    throw new Error(`Bing 翻译页面加载失败 (HTTP ${res.status})`);
  }
  const match = res.body.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),\s*"([^"]+)",\s*(\d+)\]/);
  if (!match) {
    throw new Error('Bing 翻译凭据解析失败（页面结构可能已变更）');
  }
  const [, timestamp, token, ttl] = match;
  // 会话 cookie：Bing 用它识别同一会话，缺失会返回 400
  const rawCookies = res.headers['set-cookie'];
  const cookie = (Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : [])
    .map(c => c.split(';')[0])
    .join('; ');
  // IG 是页面级请求标识
  const igMatch = res.body.match(/IG:"([^"]+)"/) || res.body.match(/_G\.IG="([^"]+)"/);
  const ig = igMatch ? igMatch[1] : '';
  const lifetime = Number(ttl) || 3_600_000;
  bingAuthCache = {
    key: timestamp,
    token,
    ig,
    cookie,
    // 提前 5 分钟过期，避免边界失效
    expiresAt: Date.now() + lifetime - 5 * 60 * 1000
  };
  return bingAuthCache;
}

/** Bing 网页翻译的并发请求数。共用一份会话凭据，过高易触发反滥用限制 */
const BING_CONCURRENCY = 3;

/** Bing 网页翻译免费接口（无 API Key，走 translator 页面同款 ttranslatev3） */
async function bingTranslate(text: string, options: TranslateOptions): Promise<{ text: string; detectedSource?: string }> {
  const { key, token, ig, cookie } = await getBingAuth(options.timeoutMs || DEFAULT_TIMEOUT);
  const from = normalizeLanguage(options.from || 'auto');
  const to = toBingLang(normalizeLanguage(options.to));

  const chunks = chunkText(text, MAX_CHUNK_CHARS);
  const results: string[] = new Array(chunks.length);
  let detectedSource: string | undefined;
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < chunks.length) {
      const index = cursor++;
      const chunk = chunks[index];
      const form = new URLSearchParams({
        fromLang: from === 'auto' ? 'en' : from,
        to,
        text: chunk,
        token,
        key
      }).toString();

      const endpoint = ig
        ? `https://cn.bing.com/ttranslatev3?isVertical=1&IG=${encodeURIComponent(ig)}&IID=translator.5028.1`
        : 'https://cn.bing.com/ttranslatev3?isVertical=1';
      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://cn.bing.com/translator',
        'Origin': 'https://cn.bing.com',
        'Accept': 'application/json'
      };
      if (cookie) { headers['Cookie'] = cookie; }
      const res = await request(endpoint, 'POST', headers, form, options.timeoutMs);
      if (res.status !== 200) {
        // 凭据可能已失效，清除缓存以便下次重新抓取
        bingAuthCache = undefined;
        throw new Error(`Bing 翻译请求失败 (HTTP ${res.status})`);
      }
      let parsed: TranslationItem[];
      try {
        parsed = JSON.parse(res.body) as TranslationItem[];
      } catch {
        throw new Error('Bing 翻译返回了无法解析的响应');
      }
      if (!Array.isArray(parsed) || !parsed[0]?.translations?.[0]?.text) {
        // 有时返回 {"statusCode":205} 表示需要刷新凭据重试
        bingAuthCache = undefined;
        throw new Error('Bing 翻译响应格式异常');
      }
      // 按原分块顺序落位，保证拼接结果与串行版本一致
      results[index] = parsed[0].translations[0].text;
      if (parsed[0].detectedLanguage?.language) {
        detectedSource = parsed[0].detectedLanguage.language;
      }
    }
  };

  // allSettled：一块失败时不让其他在途请求变成未处理的 Promise rejection
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(BING_CONCURRENCY, chunks.length) }, () => worker())
  );
  const failed = settled.find(s => s.status === 'rejected');
  if (failed && failed.status === 'rejected') { throw failed.reason; }

  return { text: results.join(''), detectedSource };
}

/**
 * 翻译文本，按配置在 Google / Bing 之间自动回退。
 */
export async function translateText(text: string, options: TranslateOptions): Promise<TranslateResult> {
  if (!text.trim()) { return { text, engine: options.engine === 'bing' ? 'bing' : 'google' }; }

  const target = normalizeLanguage(options.to);
  const source = normalizeLanguage(options.from || 'auto');
  if (target === source) {
    throw new Error('源语言与目标语言相同，无需翻译');
  }

  const engine = options.engine || 'auto';
  const engines: Exclude<TranslateEngine, 'auto'>[] =
    engine === 'auto' ? ['google', 'bing'] : [engine];

  // 先把代码块、行内代码、HTML 标签、模板变量、URL 替换为占位符，避免被翻译破坏
  const { text: guardedText, restore } = protectSegments(text);

  const errors: string[] = [];
  for (const candidate of engines) {
    try {
      const result = candidate === 'google'
        ? await googleTranslate(guardedText, { ...options, to: target, from: source })
        : await bingTranslate(guardedText, { ...options, to: target, from: source });
      return { text: restore(result.text), engine: candidate, detectedSource: result.detectedSource };
    } catch (err: unknown) {
      errors.push(`${candidate}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`翻译失败（${errors.join('；')}）。请检查网络连接、代理设置，或尝试更换翻译引擎/目标语言。`);
}
