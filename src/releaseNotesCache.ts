/**
 * 发布说明译文缓存。
 *
 * 抓取 + 翻译一期内发布说明需要数秒；缓存后再次打开可直接秒开，
 * 与 VS Code 内置发布说明的体验一致。
 * 缓存文件存放在扩展的 globalStorage 目录，按版本 + 目标语言分键。
 */

import * as fs from 'fs';
import * as path from 'path';

export interface CachedNotes {
  version: string;
  targetLanguage: string;
  markdown: string;
  engine: string;
  cachedAt: number;
}

export class ReleaseNotesCache {
  private readonly dir: string;

  constructor(storageRoot: string) {
    this.dir = path.join(storageRoot, 'release-notes-cache');
  }

  private filePath(version: string, targetLanguage: string): string {
    // 版本号里的点换成下划线，避免文件名歧义
    const safeVersion = version.replace(/[^\w.-]/g, '_');
    const safeLang = targetLanguage.replace(/[^\w-]/g, '_');
    return path.join(this.dir, safeVersion + '.' + safeLang + '.json');
  }

  /** 读取缓存；不存在或损坏时返回 undefined */
  get(version: string, targetLanguage: string): CachedNotes | undefined {
    const file = this.filePath(version, targetLanguage);
    try {
      if (!fs.existsSync(file)) { return undefined; }
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw) as CachedNotes;
      if (!parsed.markdown) { return undefined; }
      return parsed;
    } catch {
      return undefined;
    }
  }

  /** 写入缓存；失败不影响主流程 */
  set(entry: CachedNotes): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(
        this.filePath(entry.version, entry.targetLanguage),
        JSON.stringify(entry),
        'utf8'
      );
    } catch {
      // 缓存失败不应中断翻译流程
    }
  }

  /** 清空全部缓存 */
  clear(): number {
    try {
      if (!fs.existsSync(this.dir)) { return 0; }
      const files = fs.readdirSync(this.dir).filter(f => f.endsWith('.json'));
      for (const f of files) { fs.unlinkSync(path.join(this.dir, f)); }
      return files.length;
    } catch {
      return 0;
    }
  }

  /** 统计已缓存条目数 */
  count(): number {
    try {
      if (!fs.existsSync(this.dir)) { return 0; }
      return fs.readdirSync(this.dir).filter(f => f.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }
}
