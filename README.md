<p align="center">
  <img src="assets/logo/neoread-logo.svg" width="112" alt="NeoRead logo" />
</p>

<h1 align="center">NeoRead</h1>

<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a> · <a href="https://neoread.app/">官网</a> · <a href="https://github.com/cynicalight/NeoRead/releases/latest">下载</a>
</p>

> NeoRead的命名灵感完全来源于NeoVim，纪念那个离我渐渐远去的古法编辑器。

<p align="center">
  把阅读还给读者自己的本地 EPUB / PDF 阅读器。
</p>

<p align="center">
  <img src="website/assets/screenshots/bilingual-reading-ai.webp" alt="NeoRead 双语对照阅读界面：顶部多文档标签页与阅读模式切换，中间原文与译文段落联动对照，右侧 Agent 溯源问答" />
</p>

到处都在劝你“三秒总结完一本书”“十秒读完一篇论文”的时候，NeoRead 想做的事情恰恰相反：给你留一张安静的书桌，陪你耐心地把字句真正读进去。

它面向我们日常最常翻开的两种文本——需要沉浸品读的电子书，和需要反复推敲的学术论文。书架上的原文件、读到一半停下的段落、随手划下的批注与长笔记，全都保存在你自己的电脑里。不联网、不绑任何 AI 账号，你依然可以安安静静地读完一本书或一篇论文，完成全文检索、扫描件文字识别与读书笔记。第一次打开空书库时，也可以点一下「先体验示例文档」，翻翻随附的一本三章小书和两页示例论文。

## 顺应书与论文各自的脾气

一本书和一篇论文，本来就有着不同的脾气。在 NeoRead 里，EPUB 保留着章节的呼吸感与自由排版，支持连续滚动或翻页阅读，字体、字号、行距与页边距随手可调，不会被粗暴地压成死板的页码；PDF 则守住原版的双栏版面、数学公式、图表与参考文献——鼠标停在文中的引用标记上就能直接预览对应文献或位置，看完一键回到原处。多篇正在对照翻阅的书稿与论文，可以在顶部的圆角[标签页](docs/reading-tabs.md)里并排摊开，来回切换时各自停在原本读到的那一段，连右侧聊到一半的对话也原封不动；浅色、深色与温润的纸张主题，会按书库自动记住你调好的分栏宽窄。

遇到外文著作或前沿论文，「原文、对照、重排、译文」四种视角随时在标签栏切换，视线始终落在同一段落上。EPUB 按当前读到的章节即点即译，鼠标移过句子，原文与译文便轻轻呼应，哪一句译得不够贴切，悬停即可单独重译，译文的字体与字重也能独立设定。PDF 导入后默认先在本地理清正文、图表、公式与逐条拆开的参考文献，需要时再点按翻译（也可按页数上限开启自动翻译），遇上扫描版旧书或影印文献也有本地文字识别兜底。论文里的公式会带着原有编号还原，复杂的表格图片可以转换并翻译为可调列宽的表格，想核对原貌时随时切回原图；而在双语对照下连续滚动原文时，译文栏会稳稳停住不乱晃，等你的视线落定，再轻轻对齐到当前段落。

读到有感触或存疑的地方，你可以划下高亮与下划线、写一条问题批注，或者在 PDF 页面空白处摆上一张可自由拖拽缩放的批注卡片；看到关键的插图、数据表或核心公式，还能把整张图、表、公式单独圈出来记一笔，收在侧栏缩略图里随时回看，也可以直接粘贴截图写进一旁的 Markdown 笔记。所有批注在原文与译文之间互通共享。读完想要带走时，既可以把批注和目录书签一并写进原版 PDF 批量导出，也能打包成离线 Markdown 与图片压缩包，或复制一条 `neoread://` 链接放进你惯用的笔记软件里。

| PDF 重排阅读 | 论文笔记 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/6650744d-fdfa-493b-bb01-7e78c62e8b2b" alt="PDF 重排阅读" /> | <img src="https://github.com/user-attachments/assets/8381af34-c060-46fa-bd79-1bb2bb08fe47" alt="论文 Markdown 笔记" /> |

## 两间安静的书房

读闲书与专著的心境，和做文献调研时的节奏并不相同。NeoRead 把「图书库」与「[论文库](docs/paper-library.md)」分成了两间各自独立的书房，点一下侧栏标题就能在两间屋子之间切换，放错地方的文档也能跨库移动。你可以用多级分类（支持多选相邻条目一起拖拽）、标签、双语标题与阅读状态把藏书打理得井井有条，在表格、封面卡片与关系图谱之间切换视角，用快速搜索找书或直达设置项。收进书库的原文件一律以只读方式妥善保存，误删也有回收站兜底。

把一篇论文拖进论文库，作者、年份、出处、DOI、arXiv 编号与摘要会自动补全，常见会议长名也会认出大家熟悉的简称；配好 easyScholar 密钥后，期刊与会议评级便会一并显示。同一课题的补充材料可作为附件挂在论文名下，重复文献支持检测合并，彼此相关的论文还能连成双向关联、展开成一张可交互的关系图谱。平时在网页上读到好文章，用 [NeoRead Connector](docs/neoread-connector.md) 浏览器插件（支持 Chrome 与 Edge）就能把论文 PDF、题录和离线网页快照一键收进库里，也可以直接粘贴编号、链接或标题导入；早年攒在 [Zotero](docs/zotero-migration.md) 或 [EndNote](docs/endnote-migration.md) 里的旧藏书，能连同目录结构整批迁入。等到自己动笔写作时，既可以导出 GB/T 7714、APA、BibTeX、RIS 等常见引用格式，也能用 [Word / WPS 引用插件](docs/word-plugin.md)边写边插入文献。

| 论文库 | 论文详情 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c288d52f-eee1-4a8e-bf37-d7c8e49f2f9e" alt="论文库" /> | <img src="https://github.com/user-attachments/assets/553e7b02-bb16-48a3-8c7e-b0bcc17e6ddc" alt="论文详情" /> |

| 图书库 | 图书详情 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/28f238d3-c223-49c8-8c9b-5309e8e09a03" alt="图书库" /> | <img src="https://github.com/user-attachments/assets/5e76feeb-115d-44db-b04f-95cb7a603b09" alt="图书详情" /> |

## 需要时才开口的助读伙伴

在 NeoRead 里，AI 不会喧宾夺主，它只在你想找人讨论时坐到桌边。划选一段晦涩的句子、同时圈出几处上下文追问、解释公式推导或梳理章节脉络，必要时配合可选的[联网搜索](docs/web-search.md)，每一处回答和检索结果都带着原文锚点——哪怕回答还在逐字生成，点一下引用标记，左侧书页就会立刻跳回原文那一段并高亮显示，方便你亲眼核对。做深入研究时，它还能跨过眼前这一本书的边界，去翻阅你整个书库里的其他图书、论文原文、已有译文、批注与文本附件，也能在对话里直接把本地文件或在线论文收进书库。

右侧面板支持多会话并行讨论，在输入框敲下 `/` 即可调用常用提问模板，或是挂载、新建本地技能（`SKILL.md`）。如果你需要一边读技术书或论文，一边处理手头的项目与资料，可以切到 **[Work 模式](docs/side-chat-sessions.md)**：指定电脑上的一个本地文件夹，划好「仅可查看」「工作区内修改」或「完全权限」三档边界，也能按需加载项目扩展与 MCP 服务，让阅读与手头的工作自然衔接。

模型接入完全由你做主：可以在设置里连接自己的 ChatGPT、Claude 或 Kimi Code 账号（支持复制授权链接到常用浏览器登录），也可以填入 OpenAI、Anthropic、Google Gemini 等接口密钥（详见 [API 厂商适配](docs/api-provider-compatibility.md)），为日常问答与翻译分别挑选模型和思考强度。什么留在本地、什么在调用时发出，边界始终透明：PDF 导入默认只做本地解析，点击翻译或开启自动翻译后才发送正文、图题及待转换的公式与表格图片（普通插图默认不发）；EPUB 仅在点击翻译时发送当前章节；提问时只附带所选片段、按需检索到的书库上下文与近期对话；Work 模式仅在显式开启后按所选权限访问指定目录（流式交互细节见 [Agent 流式输出文档](docs/agent-streaming-contract.md)）。

| AI 回答引用 | Agent 设置 |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c5f659e9-64af-4027-979c-7b58577f61c0" alt="AI 回答中的文献引用" /> | <img src="website/assets/screenshots/settings-dark.webp" alt="Agent 设置" /> |

## 下载与本地数据

你可以从[官网](https://neoread.app/)或 [GitHub Releases](https://github.com/cynicalight/NeoRead/releases/latest) 下载桌面安装包，提供 Apple Silicon 与 Intel Mac（DMG / 更新 ZIP）、Windows x64（EXE）以及 Ubuntu / Debian Linux（`.deb`）版本。Release 安装包镜像自官方签名的 **NeoRead Pro**；本仓库完整开放源码，供自由阅读与自行编译，详情与旧版升级说明见[安装包与发版说明](docs/releasing.md)。桌面端内置更新检查、代理配置与脱敏[诊断日志](docs/diagnostics.md)导出，同时附带命令行工具 `neoread`，可在终端里通过本地运行中的服务打理书库（见[命令行说明](docs/cli.md)）。

所有图书与论文原文件都原样保存在本地文件夹中，阅读进度、批注、笔记与对话记录存放在同一书库目录的本地 SQLite 数据库里（macOS 已安装桌面版默认位于 `~/Library/Application Support/NeoRead/library/`，`pnpm desktop` 开发窗口位于 `NeoRead Dev/library/`，`pnpm dev` 网页模式位于项目根目录的 `.neoread/`）。你可以在「设置 → 书库位置」里随时把整座书库迁移到自定义文件夹（旧版书库迁移规则见[迁移说明](docs/neoread-migration.md)）；日常备份只需先关闭软件，再把整个书库文件夹复制一份即可。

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
├── web/           # React 阅读界面与双库视图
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
