/**
 * VS Code 发布说明（Release Notes）获取。
 *
 * VS Code 内置的发布说明是一个 Webview，扩展无法注入内容；
 * 但它同样从 code.visualstudio.com 拉取 Markdown 源，
 * 这里采用相同来源（实测约 474ms，比 GitHub raw 快约 7 倍）。
 */

import * as https from 'https';

const USER_AGENT = 'vscode-lens/1.2.6';
/** 官方站点，与 VS Code 内置发布说明使用同一来源 */
const OFFICIAL_BASE = 'https://code.visualstudio.com/raw';

export interface ReleaseNotes {
  /** 规范化版本号，如 1.149 */
  version: string;
  /** Markdown 正文 */
  markdown: string;
  /** 来源地址 */
  sourceUrl: string;
}

/** 把 1.149.0 / v1.149 统一成 1_149（文件名格式） */
export function toFileVersion(version: string): string {
  const trimmed = version.trim().replace(/^v/i, '');
  const parts = trimmed.split('.');
  if (parts.length < 2) { return ''; }
  return parts[0] + '_' + parts[1];
}

function fetchText(url: string, timeoutMs = 20000): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/plain,*/*' } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
  });
}

/**
 * 构造回退候选版本：从给定版本开始依次向前找。
 * 不使用 GitHub API——它未认证时每小时仅 60 次，很容易被限流；
 * 直接按版本号递减探测 raw 文件更稳定。
 */
function fallbackCandidates(major: number, minor: number, depth = 24): string[] {
  const out: string[] = [];
  let m = minor;
  const maj = major;
  for (let i = 0; i < depth && m >= 0; i++) {
    out.push(maj + '_' + m);
    m--;
    // 版本号跨大版本时保守处理：只向前回溯同一大版本
    if (m < 0) { break; }
  }
  return out;
}

/** 回退探测的并发数。过高会给官方站点带来瞬时压力，4 足以覆盖绝大多数场景 */
const FALLBACK_CONCURRENCY = 4;

/**
 * 按版本号获取发布说明。
 * 找不到精确版本时，并发回退到仓库中最新的可用版本。
 */
export async function fetchReleaseNotes(version: string): Promise<ReleaseNotes> {
  const fileVersion = toFileVersion(version);
  if (!fileVersion) {
    throw new Error('无法解析 VS Code 版本号: ' + version);
  }

  /** 从官方站点取一期发布说明；不存在或不可达时返回 null */
  const tryFetch = async (fv: string): Promise<ReleaseNotes | null> => {
    const url = OFFICIAL_BASE + '/v' + fv + '.md';
    try {
      const res = await fetchText(url);
      if (res.status !== 200 || !res.body.trim()) { return null; }
      return { version: fv.replace('_', '.'), markdown: res.body, sourceUrl: url };
    } catch {
      return null;
    }
  };

  /** 内容过少通常意味着该期仍是草稿（只有标题和占位符），回退时跳过 */
  const MIN_DRAFT_BYTES = 8000;

  const exact = await tryFetch(fileVersion);
  if (exact) { return exact; }

  // 精确版本不存在（预览版、尚未发布或版本号写错）：并发探测最近的可用一期
  const [majorStr, minorStr] = fileVersion.split('_');
  const candidates = fallbackCandidates(Number(majorStr), Number(minorStr))
    .filter(c => c !== fileVersion);
  const found: (ReleaseNotes | null)[] = new Array(candidates.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < candidates.length) {
      const index = cursor++;
      found[index] = await tryFetch(candidates[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(FALLBACK_CONCURRENCY, candidates.length) }, () => worker())
  );

  // 候选按版本号降序排列：取第一个内容完整的一期，行为与串行回退一致
  for (const notes of found) {
    if (notes && notes.markdown.length >= MIN_DRAFT_BYTES) {
      notes.version += ' (回退：' + fileVersion.replace('_', '.') + ' 暂无发布说明)';
      return notes;
    }
  }

  throw new Error('无法获取 VS Code ' + fileVersion.replace('_', '.') + ' 的发布说明，请检查网络连接');
}
