// Guide content: add a topic here to show it in the in-app guide.
import {
  Award,
  BookOpenText,
  BookSearch,
  Bot,
  FileUp,
  Highlighter,
  MousePointerClick,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { t } from "../i18n";
import type { SceneId } from "./scenes";

export interface GuideStep {
  id: string;
  title: string;
  body: string;
  scene: SceneId;
}

/** What the topic's button opens in the app. */
export type GuideAction = "settings" | "import";

export interface GuideTopic {
  id: string;
  title: string;
  icon: LucideIcon;
  steps: GuideStep[];
  action?: { kind: GuideAction; label: string };
}

export const guideTopics = (): GuideTopic[] => [
  {
    id: "agent",
    title: t("设置 Agent"),
    icon: Bot,
    action: { kind: "settings", label: t("打开设置") },
    steps: [
      {
        id: "detect",
        title: t("检测模型连接"),
        body: t(
          "打开「设置 → Agent」连接模型服务。NeoRead 会检测文本推理和图片理解，通过后即可使用。",
        ),
        scene: "detect",
      },
      {
        id: "login",
        title: t("登录厂商账号"),
        body: t(
          "选择 ChatGPT、Claude 或 Kimi Code，在浏览器完成授权，再回到 NeoRead 查看模型检测结果。",
        ),
        scene: "login",
      },
      {
        id: "api",
        title: t("或者填入 API Key"),
        body: t(
          "点击 API 卡片，填写接口地址和 Key 并保存。NeoRead 会自动拉取并检测模型，Key 只保存在本机。",
        ),
        scene: "api",
      },
      {
        id: "task-models",
        title: t("问答和翻译分开选模型"),
        body: t(
          "问答建议选能力更强的模型；翻译消耗较多，选快速模型就行，思考强度也可以调低。",
        ),
        scene: "models",
      },
    ],
  },
  {
    id: "import",
    title: t("导入论文"),
    icon: FileUp,
    action: { kind: "import", label: t("导入论文") },
    steps: [
      {
        id: "link",
        title: t("从链接导入"),
        body: t(
          "在论文库点击「导入论文」，粘贴链接，或输入 arXiv 编号、DOI、论文标题，NeoRead 会自动下载 PDF 并补全信息。",
        ),
        scene: "link",
      },
      {
        id: "pdf",
        title: t("导入本地 PDF"),
        body: t(
          "把 PDF 拖进窗口，或在「导入论文」里选择本地文件即可导入。导入后会自动处理正文，默认不自动翻译，可随时点「翻译」开始；想让短论文自动翻译，可在「设置 → 论文库」调高自动翻译的页数上限。",
        ),
        scene: "pdf",
      },
      {
        id: "zotero",
        title: t("从 Zotero 迁移"),
        body: t(
          "在「导入论文」点「从 Zotero 导入」，选中 Zotero 数据目录即可扫描并迁移 PDF、论文信息、分类、标签、笔记和批注。扫描前请完全退出 Zotero，原数据不会被修改。",
        ),
        scene: "zotero",
      },
      {
        id: "connector",
        title: t("从浏览器收录"),
        body: t(
          "在 Chrome 或 Edge 中，从 Chrome 网上应用店安装 NeoRead Connector（Edge 首次需允许来自其他商店的扩展）。在论文页面点插件图标，选好分类和标签就能把 PDF 收录进论文库，收录时需保持 NeoRead 打开。",
        ),
        scene: "connector",
      },
    ],
  },
  {
    id: "reading",
    title: t("阅读界面"),
    icon: BookOpenText,
    steps: [
      {
        id: "modes",
        title: t("四种阅读模式"),
        body: t(
          "在阅读工具栏切换「原文」「对照」「重排」「译文」。对照模式下原文和译文可左右或上下排列；重排模式按段落显示正文，译文紧跟对应原文。",
        ),
        scene: "modes",
      },
      {
        id: "assistant",
        title: t("侧栏 Agent"),
        body: t(
          "选中文字后可在浮动工具栏点「问 AI」，也会自动同步到右侧输入框；图片、AI 回答和 Mermaid 图表同样支持一键引用追问。",
        ),
        scene: "assistant",
      },
      {
        id: "themes",
        title: t("石墨与纯黑阅读"),
        body: t(
          "点工具栏「阅读外观」可切换主题，并分别调整正文、译文和 AI 的字体、字号与行距。深色模式下的图片效果可在「设置 → 显示」里调整。",
        ),
        scene: "appearance",
      },
    ],
  },
  {
    id: "reading-interaction",
    title: t("专注阅读"),
    icon: MousePointerClick,
    action: { kind: "settings", label: t("打开设置") },
    steps: [
      {
        id: "reflow",
        title: t("按段落重排正文"),
        body: t(
          "在阅读工具栏选择「重排」，译文紧跟对应的原文段落。要让 PDF 的「原文」只显示重排后的原文，在「设置 → 阅读 → 阅读界面」打开「原文重排显示」。部分原文公式需要配置 Agent 后识别。",
        ),
        scene: "reflow",
      },
      {
        id: "block-focus",
        title: t("点击段落聚焦"),
        body: t(
          "点击正文段落可聚焦当前段及对应译文，点其他段落即可切换。不需要的话，可在「设置 → 阅读」关闭「点击段落聚焦」。",
        ),
        scene: "blockFocus",
      },
      {
        id: "auto-copy",
        title: t("选中文字，自动复制"),
        body: t(
          "在「设置 → 阅读」开启「自动复制选中文字」后，拖选正文松开鼠标就会自动复制，直接粘贴即可。",
        ),
        scene: "autoCopy",
      },
    ],
  },
  {
    id: "ai-reading",
    title: t("AI 深度阅读"),
    icon: BookSearch,
    steps: [
      {
        id: "quote",
        title: t("引用文字、图片与图表"),
        body: t(
          "拖选原文、译文或 AI 回答会自动同步到输入框，无需多点一步；悬停论文图片或表格点「引用此图」，或在 AI 画出的 Mermaid / SVG 图表右上角点「引用图表」，都能带着完整上下文继续追问。",
        ),
        scene: "quote",
      },
      {
        id: "research",
        title: t("AI 自主检索原文"),
        body: t(
          "使用支持工具调用的模型时，AI 会自己翻目录、搜原文并补读相关章节，侧栏会实时显示它在查什么。点回答下方的「引用原文」，可以直接跳回并高亮对应段落。",
        ),
        scene: "research",
      },
      {
        id: "pages",
        title: t("查看 PDF 原图与思考过程"),
        body: t(
          "问到图表、表格或公式时，支持图片理解的模型会直接看对应页的 PDF 原图再回答。模型的思考过程会收在折叠栏里，点开就能查看，不会混进正文。",
        ),
        scene: "pages",
      },
      {
        id: "overview",
        title: t("生成文档概要"),
        body: t(
          "点阅读工具栏的书本图标，或在书库右键选「文档概要」，就能生成概要、主要内容、局限和核心术语。结果会保存下来供 AI 问答复用，也可以在「设置 → 阅读」开启导入后自动生成。",
        ),
        scene: "overview",
      },
    ],
  },
  {
    id: "notes",
    title: t("批注与导出"),
    icon: Highlighter,
    steps: [
      {
        id: "hover-note",
        title: t("悬停查看批注"),
        body: t(
          "阅读 EPUB 时，把鼠标移到带笔记的高亮上，旁边会直接浮出笔记内容，点铅笔图标就能编辑。",
        ),
        scene: "hoverNote",
      },
      {
        id: "export-pdf",
        title: t("导出带批注的 PDF"),
        body: t(
          "在书库右键 PDF，或在详情的更多操作里选「导出…」，勾选「原文」和 PDF 即可把高亮、划线、笔记和书签写入副本；也可以单独导出批注或对话记录。",
        ),
        scene: "exportPdf",
      },
    ],
  },
  {
    id: "journal-ranks",
    title: t("期刊评级"),
    icon: Award,
    action: { kind: "settings", label: t("打开设置") },
    steps: [
      {
        id: "ranks",
        title: t("在论文库查看期刊评级"),
        body: t(
          "在「设置 → 论文库」填入 easyScholar 密钥后，论文标题旁会显示 CCF、SCI 分区、中科院分区和影响因子等指标，可按需勾选要显示的项目。",
        ),
        scene: "ranks",
      },
      {
        id: "rank-table",
        title: t("表格布局中的期刊指标"),
        body: t(
          "配置 easyScholar 密钥后，切换到论文库表格视图，同样能在标题下方看到 CCF、SCI 分区、中科院分区和影响因子等指标。",
        ),
        scene: "rankTable",
      },
    ],
  },
  {
    id: "cli",
    title: t("命令行"),
    icon: SquareTerminal,
    action: { kind: "settings", label: t("打开设置") },
    steps: [
      {
        id: "cli",
        title: t("安装 neoread 命令"),
        body: t(
          "在「设置 → Agent → 命令行工具」安装 neoread 命令后，就能在终端检索、阅读和导入书库文档，或交给 Claude Code、Codex 等工具直接调用。使用时需保持 NeoRead 打开。",
        ),
        scene: "cli",
      },
    ],
  },
];

export interface GuidePage {
  topic: GuideTopic;
  step: GuideStep;
  /** Position within the topic. */
  index: number;
}

export const guidePages = (topics: GuideTopic[]) =>
  topics.flatMap((topic) =>
    topic.steps.map((step, index): GuidePage => ({ topic, step, index })),
  );
