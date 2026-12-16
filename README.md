<p align="center">
  <img src="assets/logo/neoread-logo.svg" width="112" alt="NeoRead logo" />
</p>

<h1 align="center">NeoRead</h1>

<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a> · <a href="https://neoread.app/">官网</a> · <a href="https://github.com/cynicalight/NeoRead/releases/latest">下载</a>
</p>

> NeoRead的命名灵感完全来源于NeoVim，纪念那个离我渐渐远去的古法编辑器。

本地优先的 EPUB / PDF 阅读器，面向长篇书籍与短篇文献，兼顾原版排版、双语对照与可溯源的 AI 助读。

<p align="center">
  <img src="website/assets/screenshots/bilingual-reading-ai.webp" alt="NeoRead 双语对照阅读界面：顶部多文档标签页与阅读模式切换，中间原文与译文段落联动对照，右侧 Agent 溯源问答" />
</p>

现在不少工具习惯把阅读简化成“上传文件、生成摘要”，但真正读懂一本书或一篇文献，依然离不开顺手的排版、准确的定位和自己的批注。

NeoRead 把原文件、阅读进度、批注与笔记全部保存在本机。不联网、不配置任何 AI 账号，也能正常阅读、搜索全文、识别扫描件文字并记录笔记；需要对照翻译或深入追问时，再按需接入你自己的模型。首次打开空库时，可点击「看看示例文档」体验内置的示例书籍与文献。

## 阅读、对照与批注

电子书和 PDF 有各自适合的阅读方式。EPUB 在应用内直接排版，支持连续滚动或翻页，字号、字体、行距与页边距都可自由调整，不会硬切成固定页码；PDF 则完整保留原版版面、公式、图表与文内引用，鼠标悬停在引用标记上即可预览对应内容并一键返回原处。阅读外文资料时，可以在「原文、对照、重排、译文」四种视图间随时切换，段落位置自动保持一致。

- **多文档标签页与界面布局**：默认在顶部[标签页](docs/reading-tabs.md)中同时打开多份书籍或文献，切换时保留各自的阅读位置与未结束的对话；目录开关、视图切换和常用阅读操作集中在标签栏，左右侧栏与双栏比例自动记忆，支持浅色、深色、纸张与跟随系统外观。
- **PDF 本地解析、公式与表格**：导入后在本地离线提取正文、图表、公式与逐条拆分的参考文献，扫描件通过本地 OCR 识别文字，需要时再点按翻译（也可设置页数上限自动翻译）；公式保留原有编号转为 LaTeX，表格图片可转换并翻译为可调列宽的表格，译文栏也可随时切回原图。
- **[语音朗读](docs/read-aloud.md)**：点顶部耳机开启朗读模式，再点 PDF 原文或译文的段首耳机，从该段连续往下读。当前段落带底色，播放控制在阅读区底部。也可以只读 PDF / EPUB 选区。Windows 和 macOS 可直接使用系统语音，无需密钥。也支持本机 Piper 和 Kokoro，以及 Fish Audio、ElevenLabs 和 OpenAI 兼容接口。云端试听和朗读会发送文字，可能产生费用。
- **顺畅的双语对照**：EPUB 按当前章节即点即译，支持单段悬停重译与独立的译文字体、字重设置；在 EPUB 或 PDF 对照模式下连续滚动原文时，译文保持不动，等滚动停稳后再一次对齐到当前段落。
- **批注、图表笔记与导出**：支持高亮、下划线、问题批注、批注标签、PDF 页内可拖拽缩放的批注卡片，也能直接给整张**图片、表格或公式**单独添加批注（侧栏显示缩略图，导出 PDF 时在角上标记），并在右侧记录支持粘贴截图的 Markdown 笔记；批注在原文与译文间互通，可连同书签写入原版 PDF 批量导出，或导出为 Markdown 与含图压缩包，支持桌面 `neoread://` 跳转链接。

| PDF 重排阅读 | 阅读笔记 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/6650744d-fdfa-493b-bb01-7e78c62e8b2b" alt="PDF 重排阅读" /> | <img src="https://github.com/user-attachments/assets/8381af34-c060-46fa-bd79-1bb2bb08fe47" alt="Markdown 阅读笔记" /> |

## 书库与文库

长篇书籍和短篇文献的整理方式并不一样。NeoRead 将资料分为**书库**与**文库**：书库用来放长篇电子书与专著（支持 EPUB / PDF），文库用来放短篇的文章、论文与文献（PDF，详见[文献管理说明](docs/paper-library.md)）。点击侧栏标题即可在书库和文库之间切换，文档也能在两库之间移动；所有导入的原文件均以只读方式保存，删除后先进入回收站，确认彻底删除前均可恢复。

- **分类、标签与多视图整理**：支持多级嵌套分类（可多选相邻条目一起拖拽）、标签批量管理与智能分类、阅读状态筛选、双语标题展示，以及表格、封面卡片与关系图谱视图；快速搜索可同时检索文档与直达设置项。
- **题录补全、评级与关系图谱**：文库导入文献后自动补全作者、年份、出处、DOI、arXiv 编号与摘要，内置常见会议全称与简称识别；填入 easyScholar 密钥后可显示期刊与会议评级；支持挂载附件、检测合并重复条目、建立双向关联并查看交互式关系图谱。
- **网页收录、迁移与写作引用**：支持通过编号、链接或标题导入；安装 [NeoRead Connector](docs/neoread-connector.md) 浏览器扩展（Chrome / Edge）后，可在网页端一键收录 PDF、题录与离线网页快照；支持从本机 [Zotero](docs/zotero-migration.md) 或 [EndNote](docs/endnote-migration.md) 批量迁入旧资料；内置 GB/T 7714、APA、BibTeX、RIS 引用导出及 [Word / WPS 引用插件](docs/word-plugin.md)。

| 文库 | 文献详情 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c288d52f-eee1-4a8e-bf37-d7c8e49f2f9e" alt="文库" /> | <img src="https://github.com/user-attachments/assets/553e7b02-bb16-48a3-8c7e-b0bcc17e6ddc" alt="文献详情" /> |

| 书库 | 书籍详情 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/28f238d3-c223-49c8-8c9b-5309e8e09a03" alt="书库" /> | <img src="https://github.com/user-attachments/assets/5e76feeb-115d-44db-b04f-95cb7a603b09" alt="书籍详情" /> |

## 可溯源的 AI 助读与 Work 模式

AI 在这里是辅助理解原文的工具，而不是替代原文的捷径。无论是解释长难句、推导公式还是梳理章节脉络，回答都会附带原文引用标记；即使回答还在流式生成，点击标记也能立即跳回并高亮对应的原文段落，方便核对上下文。什么内容留在本地、什么内容在翻译或提问时发往模型，全程清晰可控（流式交互约定见 [Agent 流式输出文档](docs/agent-streaming-contract.md)）。

- **结合原文与跨库检索**：支持选区翻译与解释、多选区联合提问、当前章节或页面总结，以及可选的[联网搜索](docs/web-search.md)；使用支持工具调用的模型时，Agent 可跨书库与文库检索并读取其他书籍、文献的原文、已有译文、批注及文本附件，也能在对话中直接导入本地文件或在线文献链接。
- **多会话、技能与 Work 模式**：右侧面板支持多会话并行提问，输入 `/` 可快速调用常用提问模板，或挂载、新建本地技能（`SKILL.md`）；切到 **[Work 模式](docs/side-chat-sessions.md)** 后，可绑定本机工作文件夹并设置「仅可查看」「工作区内修改」或「完全权限」，支持加载项目扩展与 MCP 服务，边读边处理本地项目文件。
- **自有账号与多协议 API**：可在设置中登录自己的 ChatGPT、Claude 或 Kimi Code 账号（支持复制授权链接到常用浏览器登录），也可填入 OpenAI（Chat Completions / Responses）、Anthropic Messages、Google Gemini 等接口密钥（详见 [API 厂商适配](docs/api-provider-compatibility.md)）；问答与翻译可分别选择模型和思考强度。
- **透明的外发边界**：PDF 导入默认只做本地解析，点击翻译或开启自动翻译后才发送正文、图题及待转换的公式与表格图片（普通插图默认不发）；EPUB 仅在点击翻译时发送当前章节；提问时只附带所选片段、按需检索到的上下文与近期对话；Work 模式仅在显式开启后按所选权限访问指定目录。

| AI 回答引用 | Agent 设置 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c5f659e9-64af-4027-979c-7b58577f61c0" alt="AI 回答中的原文引用" /> | <img src="website/assets/screenshots/settings-dark.webp" alt="Agent 设置" /> |

## 下载与本地数据

可从[官网](https://neoread.app/)或 [GitHub Releases](https://github.com/cynicalight/NeoRead/releases/latest) 下载桌面安装包，提供 Apple Silicon 与 Intel Mac（DMG / 更新 ZIP）、Windows x64（EXE）以及 Ubuntu / Debian Linux（`.deb`）版本。Release 安装包镜像自官方签名的 **NeoRead Pro**；本仓库开放公开源码，可直接编译运行，版本与升级说明见[安装包与发版说明](docs/releasing.md)。桌面端支持更新检查、代理配置与脱敏[诊断日志](docs/diagnostics.md)导出，并附带命令行工具 `neoread`，可在终端中通过运行中的本地服务操作书库与文库（见[命令行说明](docs/cli.md)）。

所有书籍与文献原文件都原样保存在本地文件夹中，阅读进度、批注、笔记与对话记录存放在同一目录的 SQLite 数据库里（macOS 已安装桌面版默认位于 `~/Library/Application Support/NeoRead/library/`，`pnpm desktop` 位于 `NeoRead Dev/library/`，`pnpm dev` 网页模式位于项目根目录的 `.neoread/`）。可在「设置 → 书库位置」中将数据目录迁移到自定义文件夹（旧版迁移规则见[迁移说明](docs/neoread-migration.md)）；日常备份只需先关闭软件，再复制整个数据文件夹即可。

## 从源码运行

本地编译需要 **Node.js 22+、pnpm 10.30.3 和 Go 1.26.5+**。

```sh
git clone https://github.com/cynicalight/NeoRead.git
cd NeoRead
pnpm install
pnpm desktop
```

`pnpm desktop` 会完成构建并启动桌面窗口（本地服务仅监听本机回环随机端口，随窗口关闭而退出；若安装依赖时 Electron 二进制未成功下载，可运行 `node apps/desktop/node_modules/electron/install.js` 后重试）。首次执行构建或开发命令时，会自动下载约 67 MB 的本地版面识别模型与当前平台的 PDF 渲染组件；离线环境可通过 `NEOREAD_BUILD_LAYOUT_MODEL` 与 `NEOREAD_BUILD_PDFIUM` 指定本地文件路径。

日常开发与检查常用命令：

```sh
pnpm dev           # 启动本地服务与热更新界面（请用终端输出的完整含 token 地址打开）
pnpm typecheck     # TypeScript 类型检查
pnpm test          # 运行前后端测试
pnpm build         # 构建桌面端、服务端、网页端与浏览器插件
```

仓库主要目录一览：

```text
apps/
├── desktop/       # Electron 桌面窗口与生命周期
├── web/           # React 阅读界面与书库 / 文库视图
├── server/        # Go 本地服务与 neoread 命令行工具
├── processor/     # 本地 PDF 渲染、版面识别与文字识别
├── agent/         # 内置助读 Agent 运行时
├── connector/     # NeoRead Connector 浏览器插件（Chrome / Edge）
└── cite-plugins/  # Word / WPS 引用插件
packages/
├── ui/            # 界面基础组件
├── neoread-core/  # 文档、定位、目录与批注核心定义
└── api-client/    # 本地接口类型与客户端
docs/              # 功能说明、接口文档与路线图
website/           # 官网静态页面与 README 截图
assets/            # 应用图标与社区二维码
```

**当前尚未支持之处**：目前主要面向无 DRM 加密、横排从左到右排版的 EPUB 与 PDF。受密码保护的 PDF、PDF 页面缩略图侧栏、后台全库 PDF 全文索引、Ollama 专用接入以及阅读统计暂未支持；跨页的复杂 PDF 选区暂不生成高亮，固定版式 EPUB、竖排、从右向左排版与复杂脚注仍在用更多真实书籍持续打磨。后续规划可查看[路线图](docs/roadmap.md)。

## 性能

读理工科或生物医学论文时，常会遇到包含上万个半透明散点或复杂矢量图层的页面，在不少阅读器里翻到这类大图页往往要卡顿好几秒。NeoRead 对底层 PDF.js 渲染引擎做了针对性优化（补丁说明见 [`scripts/pdfjs-patches`](scripts/pdfjs-patches/README.md)），专门改善复杂图表页的绘制速度。

以 3 篇图表密集的生物学论文为例，与 Zotero 10.0.9 自带的渲染引擎相比，**NeoRead 全文渲染总耗时从 9.20 秒降至 3.90 秒（耗时缩短 58%，速度约为 2.4 倍）**；遇到最复杂的单页大图时，等待时间可从 **3.23 秒缩短至 0.53 秒**：

| 测试论文 | Zotero 10.0.9 全文耗时 | NeoRead 全文耗时 | 全文提速效果 | 最慢单页耗时（Zotero → NeoRead） |
| --- | --- | --- | --- | --- |
| *Nature Neuroscience*（35 页） | 4.24 秒 | **1.12 秒** | **耗时缩短 74%**（约 3.8 倍速） | 3.23 秒 → **0.53 秒**（缩短 84%） |
| *Science*（17 页） | 1.79 秒 | **1.60 秒** | **耗时缩短 11%** | 0.99 秒 → **0.82 秒**（缩短 17%） |
| *Molecular Cell*（29 页） | 3.17 秒 | **1.18 秒** | **耗时缩短 63%**（约 2.7 倍速） | 2.62 秒 → **0.68 秒**（缩短 74%） |
| **三篇合计（81 页）** | 9.20 秒 | **3.90 秒** | **总耗时缩短 58%**（约 2.4 倍速） | — |

普通纯文字页两边每页都只需约 16 毫秒，日常翻阅几乎没有差别；差距主要集中在含大量半透明矢量散点的复杂图页上。若直接使用未经修改的原版 PDF.js 6.3.289，渲染完这 3 篇论文共需 41.4 秒，说明速度提升来自补丁优化，而非单纯升级依赖版本。

以上数据在 Apple M3 Pro（Electron 44 / Chromium 152，100% 缩放、2 倍视网膜屏）下实测，每篇连续运行 5 轮并取每页中位数。为保证对比一致，测试将两套 PDF.js 引擎放在同一环境中仅测量页面绘制耗时（Zotero 桌面端实际运行在 Firefox 内核上，且此处未计入 NeoRead 阅读器层面的缩放缓存与渲染调度优化）。本地复现命令：

```sh
unzip -q /Applications/Zotero.app/Contents/Resources/app/omni.ja 'resource/reader/pdf/*' -d zotero
pnpm bench:pdf-engine --pdf paper.pdf --rounds 5 \
  --engine zotero=zotero/resource/reader/pdf \
  --engine neoread=apps/web/node_modules/pdfjs-dist
```

## Star History

<a href="https://www.star-history.com/?repos=cynicalight%2FNeoRead&amp;type=date&amp;legend=top-left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=cynicalight/NeoRead&amp;type=date&amp;legend=top-left&amp;theme=dark" />
    <img src="https://api.star-history.com/svg?repos=cynicalight/NeoRead&amp;type=date&amp;legend=top-left" alt="NeoRead 的 GitHub Star 增长历史" />
  </picture>
</a>

## 致谢

感谢 [Readium](https://github.com/readium)、[PDF.js](https://github.com/mozilla/pdf.js)、[shadcn/ui](https://github.com/shadcn-ui/ui) 和 [Base UI](https://github.com/mui/base-ui)。shadcn 组件保留在 `packages/ui`，相关许可见 [packages/ui/LICENSE.md](packages/ui/LICENSE.md)。更多技术来源与归属见[第三方来源](docs/sources.md)。

[项目范围](docs/spec.md) · [路线图](docs/roadmap.md) · [OpenAPI](docs/openapi.yaml) · [验证记录](docs/verification.md)

## 交流群

欢迎交流 / 分享 / 催更，加群获取最新动向。

微信群：
<img width="360" alt="NeoRead 微信交流群二维码" src="assets/community/wechat-group.png" />

---

> 今日的世界充斥着AI的喧嚣与惶恐，我看到科技在我身后，历史在我眼前。模型带着资本和政治，裹挟着历史，无情碾过昨日。即使所有事情都被摧毁，阅读也无法被取代。你无法让ai品味一本小说，传递给你阅读的感受，因为阅读是一件私人的事情，或者说，一件人与人之间的事情。阅读是交流，人与人的思想交流，这是人类最后的事情。
