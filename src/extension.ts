import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import { IncomingMessage } from 'http';
import { parseLnkBuffer } from './lnkParser';
import { LnkEditorProvider } from './lnkEditorProvider';
import { parseAppImageBuffer } from './appImageParser';
import { AppImageEditorProvider } from './appImageEditorProvider';
import { PdfEditorProvider } from './pdfEditorProvider';
import { fetchReleaseNotes } from './releaseNotes';
import { renderMarkdownPage, renderStreamingPage, renderBlocksWithIds, renderBlockHtml } from './markdownRenderer';
import { splitIntoBlocks, isTranslatableBlock, packBlocksForTranslation, unpackBatchTranslation } from './streamBlocks';
import { ReleaseNotesCache } from './releaseNotesCache';
import { findModelDir, translateLocally } from './localTranslator';
import {
  translateText,
  normalizeLanguage,
  TARGET_LANGUAGES,
  TranslateEngine
} from './translator';


/**
 * 下载单个文件，支持 HuggingFace 的 301/302/307/308 重定向与用户取消。
 */
async function downloadFile(
  url: string,
  dest: string,
  token: vscode.CancellationToken,
  depth = 5
): Promise<void> {
  if (token.isCancellationRequested) { throw new Error('cancelled'); }

  return new Promise<void>((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'vscode-lens/' + vscode.version } }, (res: IncomingMessage) => {
      if ([301, 302, 307, 308].includes(res.statusCode || 0) && res.headers.location) {
        res.resume();
        const next = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).toString();
        downloadFile(next, dest, token, depth - 1).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode + ' 下载 ' + url));
        return;
      }
      const ws = fs.createWriteStream(dest);
      res.on('data', () => {
        if (token.isCancellationRequested) { req.destroy(); ws.destroy(); reject(new Error('cancelled')); }
      });
      res.pipe(ws);
      ws.on('finish', () => resolve());
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(180000, () => req.destroy(new Error('下载超时')));
  });
}
/** 译文替换后保存的原文快照，用于一键还原（不写入磁盘） */
interface TranslationSnapshot {
  original: string;
  translated: string;
  timestamp: number;
}
const translationSnapshots = new Map<string, TranslationSnapshot>();

/** 当前处于译文状态的编辑器 URI 集合（用于状态栏按钮切换） */
const translatedEditors = new Set<string>();

/** 读取 Lens 翻译配置 */
function getTranslationConfig() {
  const config = vscode.workspace.getConfiguration('lens.translation');
  return {
    target: normalizeLanguage(config.get<string>('targetLanguage', 'zh-CN')),
    source: normalizeLanguage(config.get<string>('sourceLanguage', 'auto')),
    engine: config.get<TranslateEngine | 'local'>('engine', 'auto'),
    /** 优先使用本地离线模型（若已下载） */
    preferLocal: config.get<boolean>('preferLocal', false)
  };
}

/** 根据 VS Code 界面语言推断一个合理的默认目标语言 */
function inferTargetLanguage(): string {
  const configured = getTranslationConfig().target;
  if (configured && configured !== 'auto') { return configured; }
  const ui = (vscode.env.language || '').toLowerCase();
  return ui.startsWith('zh') ? 'en' : 'zh-CN';
}

export function activate(context: vscode.ExtensionContext) {
  // 1. 注册 Windows .lnk 快捷方式自定义编辑器
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      LnkEditorProvider.viewType,
      new LnkEditorProvider(context),
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: true }
      }
    )
  );

  // 2. 注册 Linux .AppImage 便携软件包自定义编辑器
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      AppImageEditorProvider.viewType,
      new AppImageEditorProvider(context),
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: true }
      }
    )
  );

  // 3. 注册 PDF 文档离线预览自定义编辑器
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      PdfEditorProvider.viewType,
      new PdfEditorProvider(context),
      {
        supportsMultipleEditorsPerDocument: true,
        webviewOptions: { retainContextWhenHidden: true }
      }
    )
  );

  // 4. 注册 .lnk 导出 TS 代码命令
  const lnkDumpCmd = vscode.commands.registerCommand('lnkViewer.dumpToCode', async (uri: vscode.Uri) => {
    let targetUri = uri || vscode.window.activeTextEditor?.document.uri;
    if (!targetUri || !targetUri.fsPath.toLowerCase().endsWith('.lnk')) {
      const selected = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { 'Windows Shortcut (*.lnk)': ['lnk'] },
        openLabel: 'Select .lnk File'
      });
      if (!selected || selected.length === 0) { return; }
      targetUri = selected[0];
    }

    try {
      const buffer = await fs.promises.readFile(targetUri.fsPath);
      const parsedData = parseLnkBuffer(buffer);
      const tsCode = '/**\n * Auto-generated by MS-SHLLINK Parser\n * File: ' + targetUri.fsPath +
        '\n */\n\nexport const lnkMetadata = ' + JSON.stringify(parsedData, null, 2) + ' as const;\n';
      const doc = await vscode.workspace.openTextDocument({ content: tsCode, language: 'typescript' });
      await vscode.window.showTextDocument(doc);
    } catch (err: unknown) {
      vscode.window.showErrorMessage('解析失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  });

  // 5. 注册 .AppImage 导出 TS 代码命令
  const appimageDumpCmd = vscode.commands.registerCommand('appimageViewer.dumpToCode', async (uri: vscode.Uri) => {
    let targetUri = uri || vscode.window.activeTextEditor?.document.uri;
    if (!targetUri || !targetUri.fsPath.toLowerCase().endsWith('.appimage')) {
      const selected = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { 'Linux AppImage (*.AppImage)': ['AppImage', 'appimage'] },
        openLabel: 'Select .AppImage File'
      });
      if (!selected || selected.length === 0) { return; }
      targetUri = selected[0];
    }

    try {
      const buffer = await fs.promises.readFile(targetUri.fsPath);
      const parsedData = parseAppImageBuffer(buffer);
      const tsCode = '/**\n * Auto-generated by AppImage Parser\n * File: ' + targetUri.fsPath +
        '\n */\n\nexport const appImageMetadata = ' + JSON.stringify(parsedData, null, 2) + ' as const;\n';
      const doc = await vscode.workspace.openTextDocument({ content: tsCode, language: 'typescript' });
      await vscode.window.showTextDocument(doc);
    } catch (err: unknown) {
      vscode.window.showErrorMessage('解析失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  });

  context.subscriptions.push(lnkDumpCmd, appimageDumpCmd);

  // ------------------------------------------------------------------
  // 6. 文件翻译（浏览器式一键替换 / 还原）
  // ------------------------------------------------------------------

  /** 执行翻译：可翻译全文或当前选区；译文直接替换到编辑器，可一键还原 */
  const translateCmd = vscode.commands.registerCommand(
    'lens.translate',
    async (uri?: vscode.Uri) => {
      let editor = vscode.window.activeTextEditor;

      // 支持从资源管理器右键菜单传入文件 URI
      if (uri && uri.scheme === 'file') {
        const doc = await vscode.workspace.openTextDocument(uri);
        editor = await vscode.window.showTextDocument(doc, { preview: false });
      }
      if (!editor) {
        vscode.window.showInformationMessage('请先打开一个文本文件');
        return;
      }

      const doc = editor.document;
      const uriKey = doc.uri.toString();
      const selection = editor.selection;
      const hasSelection = !selection.isEmpty;
      const fullText = doc.getText();
      const range = hasSelection ? selection : new vscode.Range(doc.positionAt(0), doc.positionAt(fullText.length));
      const sourceText = doc.getText(range);
      if (!sourceText.trim()) {
        vscode.window.showInformationMessage('没有可翻译的文本');
        return;
      }

      const config = getTranslationConfig();
      const target = inferTargetLanguage();

      // 允许用户在执行前调整目标语言
      const choice = await vscode.window.showQuickPick(
        TARGET_LANGUAGES.map(l => ({
          label: l.label,
          description: l.code,
          picked: l.code === target
        })),
        {
          placeHolder: '翻译为...（当前引擎: ' + (config.engine === 'auto' ? '自动 Google → Bing' : config.engine.toUpperCase()) + '）',
          title: 'Lens 文件翻译'
        }
      );
      if (!choice) { return; }

      const targetLang = choice.description || target;
      const label = choice.label;

      try {
        const lineCount = sourceText.split('\n').filter(l => l.trim()).length;
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Lens 正在翻译为' + label + '…',
            cancellable: false
          },
          async (progress) => {
            // 长文本耗时较久，给出预估避免用户以为卡死
            if (lineCount > 20) {
              progress.report({ message: '共 ' + lineCount + ' 个段落，请稍候' });
            }

            // 优先使用本地离线引擎（仅支持英→中，且需已下载模型）
            const localDir = findModelDir(context.extensionUri.fsPath, context.globalStorageUri.fsPath);
            const canUseLocal = localDir && targetLang.startsWith('zh') && config.engine !== 'google' && config.engine !== 'bing';
            const wantLocal = config.engine === 'local' || (config.preferLocal && canUseLocal);

            if (wantLocal) {
              if (!localDir) {
                throw new Error('本地翻译模型未安装。请运行命令「Lens Translator: 下载本地翻译模型」，或改用在线引擎。');
              }
              progress.report({ message: '本地模型翻译中（离线）' });
              const r = await translateLocally(localDir, sourceText);
              return { text: r.text, engine: 'local' as const, detectedSource: 'en' };
            }

            return translateText(sourceText, {
              from: config.source,
              to: targetLang,
              engine: config.engine as TranslateEngine
            });
          }
        );

        // 保存原文快照：若已有快照说明这是二次翻译，必须保留最初的原文
        const offsetStart = doc.offsetAt(range.start);
        const offsetEnd = doc.offsetAt(range.end);
        const existing = translationSnapshots.get(uriKey);
        if (!existing) {
          translationSnapshots.set(uriKey, {
            original: fullText,
            translated: fullText.slice(0, offsetStart) + result.text + fullText.slice(offsetEnd),
            timestamp: Date.now()
          });
        } else {
          // 二次翻译：保留原始快照，只更新时间戳
          existing.translated = fullText.slice(0, offsetStart) + result.text + fullText.slice(offsetEnd);
          existing.timestamp = Date.now();
        }
        translatedEditors.add(uriKey);
        updateTranslationStatusBar();

        // 浏览器式：直接在编辑器里替换文本
        const success = await editor.edit(editBuilder => {
          editBuilder.replace(range, result.text);
        });
        if (!success) {
          throw new Error('编辑器替换失败，请重试');
        }

        const engineName = result.engine === 'google' ? 'Google' : 'Bing';
        const sourceInfo = result.detectedSource ? '（检测: ' + result.detectedSource + '）' : '';
        vscode.window.showInformationMessage(
          'Lens: 已翻译为' + label + '（' + engineName + sourceInfo + '），可点状态栏「还原原文」恢复'
        );
      } catch (err: unknown) {
        vscode.window.showErrorMessage('Lens 翻译失败: ' + (err instanceof Error ? err.message : String(err)));
      }
    }
  );

  /** 一键还原翻译前的原文（仅内存快照，不读取磁盘） */
  const restoreCmd = vscode.commands.registerCommand('lens.restoreTranslation', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }
    const uriKey = editor.document.uri.toString();
    const snapshot = translationSnapshots.get(uriKey);
    if (!snapshot) {
      vscode.window.showInformationMessage('当前文件没有可还原的翻译快照');
      return;
    }
    const doc = editor.document;
    const currentText = doc.getText();

    // 用户可能翻译后又手动改过内容，此时直接还原会丢掉这些修改，先确认
    if (currentText !== snapshot.translated) {
      const choice = await vscode.window.showWarningMessage(
        '文件在翻译后已被修改，还原将覆盖这些改动。是否继续？',
        { modal: true },
        '仍然还原'
      );
      if (choice !== '仍然还原') { return; }
    }

    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(currentText.length));
    const success = await editor.edit(editBuilder => {
      editBuilder.replace(fullRange, snapshot.original);
    });
    if (success) {
      translatedEditors.delete(uriKey);
      translationSnapshots.delete(uriKey);
      updateTranslationStatusBar();
      vscode.window.showInformationMessage('Lens: 已还原原文');
    }
  });

  /** 切换目标语言（直接改设置） */
  const setLanguageCmd = vscode.commands.registerCommand('lens.setTranslationLanguage', async () => {
    const current = getTranslationConfig().target;
    const picked = await vscode.window.showQuickPick(
      TARGET_LANGUAGES.map(l => ({ label: l.label, description: l.code, picked: l.code === current })),
      { placeHolder: '选择默认翻译目标语言' }
    );
    if (!picked?.description) { return; }
    await vscode.workspace.getConfiguration('lens.translation').update(
      'targetLanguage', picked.description, vscode.ConfigurationTarget.Global
    );
    vscode.window.showInformationMessage('Lens: 默认翻译目标语言已设为 ' + picked.label);
  });

  context.subscriptions.push(translateCmd, restoreCmd, setLanguageCmd);

  // ------------------------------------------------------------------
  // 7. 翻译 VS Code 发布说明
  //    内置发布说明是 Webview，无法直接注入；这里改为拉取其 Markdown 源，
  //    在普通编辑器中打开，之后即可用 lens.translate 翻译。
  // ------------------------------------------------------------------

  /** 发布说明译文缓存（存放在扩展的 globalStorage 目录） */
  const releaseNotesCache = new ReleaseNotesCache(context.globalStorageUri.fsPath);

  /**
   * 获取 VS Code 发布说明并翻译，直接在编辑器中打开译文。
   * 版本号解析顺序：显式传入 > 当前 VS Code 版本 > 询问用户。
   */
  const releaseNotesCmd = vscode.commands.registerCommand(
    'lens.openReleaseNotes',
    async (versionArg?: string | vscode.Uri) => {
      // 从编辑器标题栏点击时，VS Code 会传入 URI，这里忽略它
      let version = typeof versionArg === 'string' ? versionArg : vscode.version;
      if (!version) {
        const input = await vscode.window.showInputBox({
          title: 'Lens: 翻译 VS Code 发布说明',
          prompt: '输入要查看的版本号，例如 1.149 或 1.150.0',
          value: '1.149'
        });
        if (!input) { return; }
        version = input;
      }

      const config = getTranslationConfig();
      const targetLang = inferTargetLanguage();

      // 1) 缓存命中：直接秒开，无需任何网络
      const cached = releaseNotesCache.get(version, targetLang);
      if (cached) {
        const panel = vscode.window.createWebviewPanel(
          'lens.releaseNotesTranslated',
          'VS Code ' + cached.version + ' 发布说明（缓存）',
          vscode.ViewColumn.Active,
          { enableScripts: false, retainContextWhenHidden: true }
        );
        panel.webview.html = renderMarkdownPage(
          cached.markdown,
          'VS Code ' + cached.version + ' 发布说明'
        );
        return;
      }

      // 2) 未命中：先取原文并立刻渲染，然后逐块翻译、流水式替换
      let notes;
      try {
        notes = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Lens: 正在获取 VS Code ' + version + ' 发布说明…',
            cancellable: false
          },
          async () => fetchReleaseNotes(version)
        );
      } catch (err: unknown) {
        vscode.window.showErrorMessage('Lens: ' + (err instanceof Error ? err.message : String(err)));
        return;
      }

      const blocks = splitIntoBlocks(notes.markdown);
      const panel = vscode.window.createWebviewPanel(
        'lens.releaseNotesTranslated',
        'VS Code ' + notes.version + ' 发布说明',
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true }
      );

      // 首屏立刻显示原文（带块 id，便于后续替换）
      panel.webview.html = renderStreamingPage(
        null,
        'VS Code ' + notes.version + ' 发布说明',
        blocks.length,
        renderBlocksWithIds(blocks.map((b: { source: string }) => b.source))
      );

      // 3) 后台批量翻译：把小块合并成接近接口上限的大块，请求数从「块数」降到「批数」
      void (async () => {
        const translated = new Array<string>(blocks.length);
        const translate = (text: string) => translateText(text, {
          from: config.source,
          to: targetLang,
          engine: config.engine === 'local' ? 'auto' : config.engine
        });

        // 不可翻译的块首屏已是原文，直接计入进度
        let doneCount = 0;
        for (const block of blocks) {
          if (!isTranslatableBlock(block.source)) {
            translated[block.index] = block.source;
            doneCount++;
          }
        }
        const publishBlock = async (index: number) => {
          await panel.webview.postMessage({
            type: 'updateBlock', index, html: renderBlockHtml(translated[index])
          });
          await panel.webview.postMessage({
            type: 'done', text: '正在翻译 ' + (++doneCount) + '/' + blocks.length
          });
        };

        const batches = packBlocksForTranslation(blocks);
        let cursor = 0;
        const concurrency = 3;

        const worker = async (): Promise<void> => {
          while (cursor < batches.length) {
            const batch = batches[cursor++];
            let parts: string[] = [];
            try {
              parts = unpackBatchTranslation((await translate(batch.combined)).text, batch.indices.length);
            } catch {
              // 整批失败时逐块兜底，避免一批连坐导致大片原文
            }
            if (parts.length !== batch.indices.length || parts.some(p => !p.trim())) {
              for (const index of batch.indices) {
                try {
                  translated[index] = (await translate(blocks[index].source)).text;
                } catch {
                  translated[index] = blocks[index].source;
                }
              }
            } else {
              batch.indices.forEach((index, i) => { translated[index] = parts[i]; });
            }
            for (const index of batch.indices) { await publishBlock(index); }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, batches.length) }, () => worker())
        );

        // 全部完成后写缓存，下次秒开
        releaseNotesCache.set({
          version,
          targetLanguage: targetLang,
          markdown: translated.join('\n\n'),
          engine: config.engine === 'auto' ? 'google' : config.engine,
          cachedAt: Date.now()
        });
        await panel.webview.postMessage({ type: 'done', text: '翻译完成' });
      })();
    }
  );

  /** 清除发布说明译文缓存 */
  const clearCacheCmd = vscode.commands.registerCommand('lens.clearReleaseNotesCache', async () => {
    const n = releaseNotesCache.clear();
    vscode.window.showInformationMessage(
      n > 0 ? 'Lens: 已清除 ' + n + ' 份发布说明缓存' : 'Lens: 缓存已是空的'
    );
  });

  /** 强制重新抓取并翻译（忽略缓存） */
  const refreshCmd = vscode.commands.registerCommand('lens.refreshReleaseNotes', async () => {
    releaseNotesCache.clear();
    await vscode.commands.executeCommand('lens.openReleaseNotes');
  });

  context.subscriptions.push(releaseNotesCmd, clearCacheCmd, refreshCmd);

  /**
   * 下载本地翻译模型（约 107MB）。
   * 不打包进扩展，避免 VSIX 体积暴涨；用户首次使用时按需下载。
   */
  const downloadModelCmd = vscode.commands.registerCommand('lens.downloadLocalModel', async () => {
    const targetDir = path.join(context.globalStorageUri.fsPath, 'models', 'en-zh-onnx');
    const existing = findModelDir(context.extensionUri.fsPath, context.globalStorageUri.fsPath);
    if (existing) {
      const pick = await vscode.window.showInformationMessage(
        '本地翻译模型已安装：' + existing,
        '重新下载', '取消'
      );
      if (pick !== '重新下载') { return; }
    }

    const consent = await vscode.window.showInformationMessage(
      '将下载中英离线翻译模型（约 107 MB），用于无需联网的本地翻译。是否继续？',
      { modal: true },
      '下载'
    );
    if (consent !== '下载') { return; }

    const files = [
      'config.json', 'generation_config.json', 'tokenizer.json', 'tokenizer_config.json',
      'special_tokens_map.json', 'source.spm', 'target.spm', 'vocab.json',
      'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'
    ];
    const base = 'https://huggingface.co/Xenova/opus-mt-en-zh/resolve/main/';

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Lens: 下载本地翻译模型', cancellable: true },
      async (progress, token) => {
        let done = 0;
        for (const file of files) {
          if (token.isCancellationRequested) { return; }
          progress.report({ message: file + ' (' + (done + 1) + '/' + files.length + ')' });
          const dest = path.join(targetDir, file);
          await fs.promises.mkdir(path.dirname(dest), { recursive: true });
          await downloadFile(base + file, dest, token);
          done++;
        }
      }
    );

    vscode.window.showInformationMessage('Lens: 本地翻译模型已就绪，可在设置中把引擎切换为 local');
  });

  context.subscriptions.push(downloadModelCmd);



  // 状态栏按钮：有译文快照时显示「还原原文」，否则显示「翻译」
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'lens.translate';
  statusBarItem.text = '$(globe) 翻译';
  statusBarItem.tooltip = 'Lens: 翻译当前文件 / 选区（免费 Google / Bing）';
  statusBarItem.show();

  function updateTranslationStatusBar() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { statusBarItem.hide(); return; }
    // 允许 file（普通文件）与 untitled（发布说明等内存文档）；
    // 其余方案（如只读输出面板）不提供翻译入口
    const scheme = editor.document.uri.scheme;
    if (scheme !== 'file' && scheme !== 'untitled') { statusBarItem.hide(); return; }
    if (editor.document.isClosed) { statusBarItem.hide(); return; }
    const isTranslated = translatedEditors.has(editor.document.uri.toString());
    statusBarItem.command = isTranslated ? 'lens.restoreTranslation' : 'lens.translate';
    statusBarItem.text = isTranslated ? '$(undo) 还原原文' : '$(globe) 翻译';
    statusBarItem.show();
  }

  context.subscriptions.push(
    statusBarItem,
    vscode.window.onDidChangeActiveTextEditor(updateTranslationStatusBar),
    vscode.workspace.onDidCloseTextDocument(doc => {
      const key = doc.uri.toString();
      translationSnapshots.delete(key);
      translatedEditors.delete(key);
      updateTranslationStatusBar();
    })
  );
  updateTranslationStatusBar();
}

export function deactivate() {}