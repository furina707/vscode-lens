# Lens for VS Code

🔍 **Lens** 是一个专为 VS Code 设计的通用文件透视、编辑与离线原生预览扩展。

透视黑盒，化繁为简。致力于将原本在 VS Code 中打不开或仅显示乱码/二进制的文件格式，转化为直观、可交互的可视化面板与结构化数据。

---

## ✨ 核心能力

### 1. Windows `.lnk` 快捷方式（[MS-SHLLINK] 规范）
- **高标准规范支持**：纯 TypeScript + Node.js 原生 Buffer 解析，保留 100ns 纳秒级 FILETIME 时间戳、全套 LinkFlags (27项)、FileAttributes (13项)、卷信息及 ExtraData（分布式追踪 GUID、AppUserModelID 等）。
- **三模式编辑与安全保存**：
  - 📋 **表单视图 (GUI Form)**：可视化修改目标路径（带浏览文件选择器）、启动参数、起始位置与运行模式。
  - 📄 **INI 视图**：类 Linux 快捷方式的轻量纯文本编辑。
  - `{ }` **JSON 视图**：标准结构化配置。
  - 💾 **即时写回**：直接按下 `Ctrl+S` / `Cmd+S` 重新构建并保存为 Windows 原生 `.lnk` 二进制文件。

### 2. Linux `.AppImage` 便携软件包（Type 1 & Type 2）
- **跨平台免挂载深度解析**：无需 Linux 环境或 squashfs-tools，纯原生 Buffer + zlib 极速解析。
- **ELF 运行时分析**：识别 x86_64 / AArch64 指令集、Type 2 标识、运行时尺寸与入口点。
- **内嵌 `[Desktop Entry]` 提取**：自动读取 SquashFS 4.0 超级块与目录树，提取应用名称、执行指令、图标、分类与版本。
- **组件清单与快捷指令**：完整展示打包组件清单，一键导出 `.desktop`，一键复制 Linux 快速启动命令。

### 3. PDF 文档（`.pdf`）离线极速渲染
- **毫秒级开屏**：内置 Mozilla PDF.js 引擎，预载同源消息处理，彻底消除跨域 Worker 阻塞超时。
- **虚拟化与懒加载**：首屏秒开可见，配合 `IntersectionObserver` 按需绘制，翻阅顺畅不卡顿。
- **全套阅读交互**：高 DPI Canvas 渲染、页面缩放、顺时针 90° 旋转、连续滚动追踪与详细文档元数据检视。


### 7. 本地离线翻译（可选）
Lens 可加载本地 ONNX 模型，实现**完全离线**的中英翻译：无需联网、无 API Key、无频率限制。

- 执行命令面板 `Lens Translator: Download Local Translation Model (en-zh, ~107MB)` 下载模型
- 在设置中将 `lens.translation.engine` 设为 `local`，或设 `lens.translation.preferLocal: true` 让模型可用时自动优先本地
- 运行时依赖已打包进扩展（约 29MB），模型按需下载（约 107MB）

基于 Helsinki-NLP/opus-mt-en-zh 量化模型，首次加载约 1.7 秒，之后约 1 秒/句。仅支持英→中。
---

## 🚀 使用方式

- **打开文件**：在 VS Code 资源管理器中直接左键单击任意支持的文件（`.lnk`、`.AppImage`、`.pdf`）。
- **右键选择**：亦可通过右键菜单选择 `Open With... -> LNK / AppImage / PDF Viewer`。
- **导出强类型代码**：支持在命令面板中一键导出结构化元数据为 TypeScript 代码，方便二次开发。

### 4. 文件翻译（浏览器式一键替换）
- **任意文本文件**：对当前打开的 `.txt`、`.md`、`.json`、代码文件等，或编辑器中选中的文字进行翻译。
- **一键替换 / 还原**：像浏览器整页翻译一样，译文直接替换到编辑器中；点状态栏「还原原文」即可恢复，不改动磁盘文件。
- **免费双引擎**：使用 Google / Bing 免费匿名翻译接口，**无需 API Key**；`auto` 模式优先 Google，不可达时自动回退 Bing。
- **结构保留**：按行切分翻译，Markdown 标题、列表、代码注释的换行结构不会被破坏。
- **使用方法**：编辑器右键选择 `Lens Translator: Translate File / Selection`，或点右下角状态栏 `$(globe) 翻译`。
- **配置**：`lens.translation.targetLanguage`（默认 `zh-CN`）、`lens.translation.sourceLanguage`（`auto`）、`lens.translation.engine`（`auto`/`google`/`bing`）。

### 5. 支持的翻译目标语言
简体中文、繁体中文、英语、日语、韩语、法语、德语、西班牙语、俄语、意大利语、葡萄牙语、阿拉伯语。

### 6. 翻译 VS Code 发布说明
VS Code 内置的"发行说明"是 Webview，扩展无法直接注入翻译；Lens 改为拉取其 **Markdown 源文件**在编辑器中打开，之后即可用同样的翻译能力处理。

```
命令面板 → Lens Translator: Open VS Code Release Notes (translatable)
编辑器右键 → 同名菜单项
```

打开后可直接点状态栏 `🌐 翻译` 得到中文版发布说明，Markdown 标题、列表、代码块、链接锚点均保持原样。

点击后 Lens 会自动完成：识别当前 VS Code 版本 → 拉取对应 Markdown → 翻译 → **以渲染后的网页面板打开译文**，阅读体验与原发布说明页面一致。

首次打开需要抓取并翻译（约 4~5 秒），译文会缓存在扩展的 globalStorage 中；**之后再次打开同一版本为秒开**，与 VS Code 内置发布说明体验一致。

```
命令面板 → Lens Translator: Refresh Release Notes (ignore cache)   # 强制重新翻译
命令面板 → Lens Translator: Clear Release Notes Cache             # 清空缓存
```

---

## 🧪 开发与测试

```bash
npm run compile      # 编译 TypeScript
npm test             # 翻译引擎冒烟测试（10 项）
npm run package      # 打包 VSIX
npm run lint         # 代码检查
```

**发布脚本**（需配置 `VSCE_PAT`）：

```bash
npm run publish:patch   # 1.2.4 -> 1.2.5
npm run publish:minor   # 1.2.4 -> 1.3.0
npm run publish:major   # 1.2.4 -> 2.0.0
```
