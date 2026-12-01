<p align="center">
  <img src="assets/logo/neoread-logo.svg" width="112" alt="NeoRead logo" />
</p>

<h1 align="center">NeoRead</h1>

<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a> · <a href="https://neoread.app/">官网</a> · <a href="https://github.com/cynicalight/NeoRead/releases/latest">下载</a>
</p>

> NeoRead的命名灵感完全来源于NeoVim，纪念那个离我渐渐远去的古法编辑器。

<p align="center">
  本地优先的 EPUB / PDF 阅读器，专注阅读本身——追求最好的 PDF 与 EPUB 阅读体验，并在需要时提供可溯源的 AI 助读。
</p>

<p align="center">
  <img src="website/assets/screenshots/pdf-bilingual-ai.webp" alt="NeoRead 的 PDF 双语阅读界面：左侧目录，中间原文与译文，右侧 AI 助读" />
</p>

NeoRead 面向电子书与学术论文两种核心阅读场景，把排版、定位、批注、笔记与双语对照打磨到顺手。所有原文件、阅读进度、批注与笔记都保存在本机；AI 是可选的助读能力，由内置 Pi 运行，支持接入 ChatGPT、Claude、Kimi Code 账号或各类兼容 API。

可从[官网](https://neoread.app/)了解项目。新的 [GitHub 正式版](https://github.com/cynicalight/NeoRead/releases/latest)镜像官方签名的 **NeoRead Pro** 安装包（Apple Silicon Mac 的 DMG / 应用内更新 ZIP 与 Windows x64 的 EXE，暂不提供 Intel Mac 或 Linux 安装包）。这些安装包并非由本仓库构建；本仓库保留公开源码，可直接从源码运行。旧开源版的升级条件见[安装包与发版说明](docs/releasing.md)。

## 专注阅读本身

两种格式各自保留最契合其排版的阅读方式，不把 EPUB 简化成 PDF 页码，也不破坏 PDF 的原始版面：

| 能力 | EPUB | PDF |
| --- | --- | --- |
| 阅读内核 | 应用内渲染清理后的章节，Readium Go Toolkit 解析 | PDF.js 原版渲染 + 本地版面解析 |
| 导航 | 分级目录、章节跳转、章内与跨章链接 | Outline 目录、页码跳转、内部引用悬停预览与返回 |
| 排版与视图 | 连续滚动 / 翻页，字号、字体、行距、页边距 | 缩放与位置恢复、原文重排、双语对照与译文视图 |
| 翻译与识别 | 按章按需翻译，原文与译文联动定位 | 本地版面模型 + 本地 OCR，翻译正文/图题，公式转 LaTeX |
| 搜索 | SQLite FTS5，配合字面子串匹配 | 逐页文本搜索（含扫描件 OCR 文本层） |
| 定位与批注 | 章节资源、稳定段落 ID 与字符范围 | 页码与归一化选区矩形 |

**阅读与批注**

- **多文档标签页与克制布局**：同时打开多篇论文或图书并保留阅读位置与对话（详见[标签页说明](docs/reading-tabs.md)）；左侧目录与搜索、中间正文、右侧笔记与 AI，分栏宽度与比例按书库自动记忆；支持浅色、深色、纸张与跟随系统主题。
- **PDF 深度阅读**：内置本地版面模型离线提取版面与图片区域，支持扫描 PDF 本地 OCR（macOS 系统引擎 / Paddle）；支持原版、原文重排、双语对照与译文模式；原文连续滚动时译文保持稳定，停稳后一次对齐；悬停段落或图片可复制、放大查看原图或交由 AI 解释。
- **EPUB 顺手阅读**：正文在应用内连续滚动或翻页阅读，按章按需翻译；原文与译文句子悬停联动，译文可独立设置字体、字号与字重。
- **批注与图文笔记**：高亮、下划线、问题批注、批注标签与 Markdown 图文笔记；批注在原文与译文间共享，支持悬停预览、筛选、搜索与撤销；可导出带批注 PDF（含译文批注）、Markdown 与含图 ZIP，支持桌面 `neoread://` 链接。

| PDF 重排阅读 | 论文笔记 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/6650744d-fdfa-493b-bb01-7e78c62e8b2b" alt="PDF 重排阅读" /> | <img src="https://github.com/user-attachments/assets/8381af34-c060-46fa-bd79-1bb2bb08fe47" alt="论文 Markdown 笔记" /> |

**图书与论文双库**

- **独立书库管理**：图书库（EPUB / PDF）与论文库（PDF）分开管理并可互移；支持嵌套分类、标签、智能分类、列表/表格视图、阅读状态、批量操作与回收站保护。
- **论文题录、评级与图谱**：导入后自动补全作者、年份、出处、DOI、arXiv 与摘要，内置常见会议全称/简称表；配置 easyScholar 密钥后显示期刊与会议评级；支持双语标题、重复检测合并、双向相关论文与关系图谱。详见[论文库说明](docs/paper-library.md)。
- **收录、迁移与引用**：支持通过编号、链接或标题导入；配合 [NeoRead Connector](docs/neoread-connector.md) 浏览器扩展（Chrome / Edge）一键收录论文 PDF、题录与离线网页快照；支持从本机 [Zotero](docs/zotero-migration.md) 或 [EndNote](docs/endnote-migration.md) 迁移；内置 GB/T 7714、APA、BibTeX、RIS 引用导出及 [Word 引用插件](docs/word-plugin.md)。

| 论文库 | 论文详情 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c288d52f-eee1-4a8e-bf37-d7c8e49f2f9e" alt="论文库" /> | <img src="https://github.com/user-attachments/assets/553e7b02-bb16-48a3-8c7e-b0bcc17e6ddc" alt="论文详情" /> |
| 图书库 | 图书详情 |
| <img src="https://github.com/user-attachments/assets/28f238d3-c223-49c8-8c9b-5309e8e09a03" alt="图书库" /> | <img src="https://github.com/user-attachments/assets/5e76feeb-115d-44db-b04f-95cb7a603b09" alt="图书详情" /> |

**可溯源的 AI 助读（可选）**

- **始终锚定原文**：选区翻译与解释、多选区引用、章节或当页总结、常用 Prompt 与可选联网搜索；回答中的出处标记可直接跳回并高亮对应原文，生成过程中即可点击跳转。
- **灵活接入**：在设置中通过账号连接 ChatGPT、Claude 或 Kimi Code，或填写各类 OpenAI / Anthropic 兼容 API Key；问答与翻译可分别选择模型和思考强度。

| AI 回答引用 | Agent 设置 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c5f659e9-64af-4027-979c-7b58577f61c0" alt="AI 回答中的文献引用" /> | <img src="website/assets/screenshots/settings-dark.webp" alt="Agent 设置" /> |

**桌面体验与工具**

- **应用内更新与诊断**：支持应用内检查与下载更新、系统/手动代理配置及脱敏[诊断日志](docs/diagnostics.md)导出。
- **命令行工具**：附带 `neoread` CLI，可通过本机运行中的服务操作书库与文档，详见[命令行说明](docs/cli.md)。

空书库中可点击「先体验示例文档」，加载项目附带的原创三章 EPUB 和两页 PDF。

## 快速开始

需要 **Node.js 22+、pnpm 10.30.3 和 Go 1.26.5+**。

```sh
git clone https://github.com/cynicalight/NeoRead.git
cd NeoRead
pnpm install
pnpm desktop
```

`pnpm desktop` 会构建 Go 服务、Web 界面和 Electron 并启动桌面窗口。主 API 仅监听本机回环随机端口，随应用关闭。

若安装时 Electron 二进制未成功下载，可运行以下命令后重试：

```sh
node apps/desktop/node_modules/electron/install.js
```

## 使用 AI 与隐私边界

AI 是可选功能。本地阅读、搜索、OCR 与批注不需要登录任何 AI 账户。

- **账号接入**：在「设置 → Agent」中打开 ChatGPT、Claude 或 Kimi Code，按浏览器授权或设备验证码流程登录；实际可用模型以账号检测结果为准。
- **API 接入**：填写接口地址、Key 与模型，默认按官方地址识别协议，也可手动选择 OpenAI Chat Completions 或 Anthropic Messages。Key 仅保存在本机后端。各厂商思考强度适配见 [API 厂商适配](docs/api-provider-compatibility.md)。
- **本地模型与离线能力**：应用内置约 67 MB 的版面模型，首次解析 PDF 即可离线提取版面与图片区域，无需安装 Python。未配置主 Agent 时，原文阅读、OCR 与图片悬停仍可正常使用。
- **外发数据说明**：调用 AI 时，相关内容会离开本机——启用主 Agent 后，PDF 正文与图题会发送翻译，公式图片会发送转换为 LaTeX（图表与普通图片默认不发）；EPUB 仅在点击「翻译本章」后发送该章正文；提问时附带选区、标题与摘要、按需章节上下文及近期对话。Pi worker 运行在私有临时目录，流式输出约定见 [Agent 流式输出文档](docs/agent-streaming-contract.md)。

## 本地数据

原文件保存在文件系统，文档信息、阅读进度、批注、对话与全文索引存放在 SQLite。本仓库不包含云同步。

| 运行方式 | 默认数据目录 |
| --- | --- |
| 已安装桌面版 | Electron `userData/library/`（macOS 为 `~/Library/Application Support/NeoRead/library/`） |
| 未打包桌面版（`pnpm desktop`） | macOS 为 `~/Library/Application Support/NeoRead Dev/library/` |
| 浏览器开发模式（`pnpm dev`） | 项目根目录的 `.neoread/` |

桌面版可在 **设置 → 书库位置** 中迁移到自定义文件夹（路径不可包含 `?`）；自定义位置记录在 `userData/library-location.json`。旧 Reader 书库的自动迁移与清理规则见[迁移说明](docs/neoread-migration.md)。

```text
library/
├── neoread.sqlite       # 文档信息、阅读记录、对话、设置与全文索引
├── books/               # EPUB / 图书 PDF 原文件
├── papers/              # 论文 PDF 原文件
├── cache/               # EPUB 资源；PDF analysis 下的 Markdown、图片与解析稿
└── ai-work/             # Pi worker 临时目录，请求结束后移除
```

备份前请先关闭应用，再复制整个数据目录。本地 API 每次启动生成随机 token 并校验 Host / Origin；EPUB 导入会清理活动内容并保持原文件不变。

## 开发与结构

启动 Go 服务与带热更新的 Web 界面：

```sh
pnpm dev
```

终端会输出 `http://127.0.0.1:5173/#token=…`，请用完整地址打开（请勿分享含 token 的地址）。开发模式默认不监听扩展端口与 `neoread://` 协议，可分别通过 `NEOREAD_DEV_CONNECTOR=1`、`NEOREAD_DEV_PROTOCOL=1` 启用。

首次执行 `pnpm dev`、`pnpm desktop` 或 `pnpm build` 会下载约 67 MB 的固定版本版面模型到 `apps/processor/models/`（不进入 Git）；离线构建可通过 `NEOREAD_BUILD_LAYOUT_MODEL` 指定本地权重绝对路径。

```sh
pnpm typecheck     # TypeScript 类型检查
pnpm test          # Go 集成测试与 Vitest
pnpm build         # 构建 Agent、Processor、Go、Web、Electron 与 Connector
pnpm api:generate  # 从 OpenAPI 重新生成客户端类型
```

前端采用 React、TypeScript、Vite、Tailwind CSS、shadcn/ui（Base UI）与 Zustand；Electron 负责桌面窗口、更新与服务生命周期；Go 负责本地存储、SQLite、搜索与 AI 调度；PDF 版面解析由 Node 处理器通过 ONNX Runtime 在本机完成。

```text
apps/
├── desktop/       # Electron main / preload
├── web/           # React 界面、PDF.js 与 EPUB 阅读适配器
├── server/        # Go 本地服务与 neoread CLI
├── processor/     # PDF 版面解析、本地版面模型与 OCR
├── agent/         # 内置 Pi 运行时与 worker
├── connector/     # NeoRead Connector 浏览器扩展
└── cite-plugins/  # Word 引用插件
packages/
├── ui/            # shadcn/ui + Base UI 组件
├── neoread-core/  # Document、Location、TOC、Annotation、ReaderAdapter
└── api-client/    # OpenAPI 类型与 API 客户端
docs/              # 设计规格、路线图、接口与验证记录
website/           # 项目官网静态页面与 README 截图
assets/            # Logo 源文件与应用图标
```

## 当前限制

当前主要面向无 DRM、横排从左到右的可重排 EPUB 与 PDF。尚未支持密码 PDF 输入、PDF 缩略图、后台 PDF 全文索引、跨文档 AI 检索、Ollama 与阅读统计；复杂跨页 PDF 选区暂不创建高亮。固定版式 EPUB、竖排、RTL 与复杂脚注仍需更多真实样本验证。

更多规划见[路线图](docs/roadmap.md)。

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

抖音搜 `bu44er` 有 500 人反馈大群。

---

> 今日的世界充斥着AI的喧嚣与惶恐，我看到科技在我身后，历史在我眼前。模型带着资本和政治，裹挟着历史，无情碾过昨日。即使所有事情都被摧毁，阅读也无法被取代。你无法让ai品味一本小说，传递给你阅读的感受，因为阅读是一件私人的事情，或者说，一件人与人之间的事情。阅读是交流，人与人的思想交流，这是人类最后的事情。
