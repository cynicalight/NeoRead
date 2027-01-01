import { t } from "./i18n";
/** Settings tabs. Announcements may link a tab by name (`neoread:settings/<tab>`). */
export const settingsTabs = [
  "agent",
  "skills",
  "mcp",
  "display",
  "reading",
  "diagnostics",
  "papers",
] as const;
export type SettingsTab = (typeof settingsTabs)[number];

/** Legacy keys a notification or notice can name; "ocr" and "gpu" are blocks inside 阅读 › 文档处理. */
export const settingsSections = [...settingsTabs, "ocr", "gpu"] as const;
export type SettingsSection = (typeof settingsSections)[number];

/** Where the settings dialog opens: a tab, and optionally the element to reveal. */
export type SettingsTarget = {
  tab: SettingsTab;
  /** Id of a block inside the tab; scrolling lands there. */
  anchor?: string;
};

export const settingsTabLabels: Record<SettingsTab, string> = {
  agent: "Agent",
  get skills() { return t("技能"); },
  mcp: "MCP",
  get display() {
    return t("显示");
  },
  get reading() {
    return t("阅读");
  },
  get diagnostics() {
    return t("诊断");
  },
  get papers() {
    return t("论文库");
  },
};

export function sectionTarget(section: SettingsSection): SettingsTarget {
  if (section === "ocr") return { tab: "reading", anchor: "settings-ocr" };
  if (section === "gpu") return { tab: "reading", anchor: "settings-gpu" };
  return { tab: section };
}

/** A block inside a settings tab, findable from quick search. */
export type SettingsDestination = {
  /** Element id in the settings dialog. */
  id: string;
  tab: SettingsTab;
  title: string;
  /** Extra words, including English and older names, that should match. */
  keywords: string;
};

export const settingsDestinations: SettingsDestination[] = [
  { id: "settings-skills", tab: "skills", get title() { return t("技能"); }, keywords: "skills 已安装" },
  { id: "settings-mcp", tab: "mcp", get title() { return t("MCP 服务器"); }, keywords: "mcp servers stdio http" },
  {
    id: "settings-agent-connection",
    tab: "agent",
    get title() {
      return t("Agent 连接");
    },
    keywords: "agent 模型 model api key 密匙 供应商 provider 登录 neoread",
  },
  {
    id: "settings-task-models",
    tab: "agent",
    get title() {
      return t("任务模型");
    },
    keywords: "task 模型 model 翻译 视觉 检索",
  },
  {
    id: "settings-agent-token-usage",
    tab: "agent",
    get title() {
      return t("显示 Agent 回答消耗的 Token");
    },
    keywords: "tokens usage 用量",
  },
  {
    id: "settings-web-search",
    tab: "agent",
    get title() {
      return t("联网搜索");
    },
    keywords: "web search 搜索 联网",
  },
  {
    id: "settings-command-line",
    tab: "agent",
    get title() {
      return t("命令行工具");
    },
    keywords: "cli command line 终端 neoread 命令",
  },
  {
    id: "settings-translation-prompt",
    tab: "agent",
    get title() {
      return t("翻译提示词");
    },
    keywords: "prompt 翻译 translation",
  },
  {
    id: "settings-custom-prompts",
    tab: "agent",
    get title() {
      return t("常用提示词");
    },
    keywords: "prompt 自定义",
  },
  {
    id: "settings-appearance",
    tab: "display",
    get title() {
      return t("外观");
    },
    keywords:
      "主题 theme 深浅色 配色 颜色 主题色 brand 阅读悬停高亮色 hover highlight 动态效果 animation motion",
  },
  {
    id: "settings-primary-language",
    tab: "display",
    get title() {
      return t("首语言");
    },
    keywords:
      "语言 language 界面语言 interface 翻译 translation 首语言 primary 中文 english",
  },
  {
    id: "settings-library-display",
    tab: "display",
    get title() {
      return t("书库", { context: "settings" });
    },
    // The merged group keeps each control's own label, localized, as a keyword.
    get keywords() {
      const labels = [
        t("主要模式"),
        t("双语标题"),
        t("显示作者名称"),
        t("表格显示列"),
      ].join(" ");
      return `${labels} library primary mode 主库 论文库 图书库 默认 bilingual titles 标题 译名 作者 author table columns 表格 列`;
    },
  },
  {
    id: "settings-annotation",
    tab: "reading",
    get title() {
      return t("划词与批注");
    },
    keywords:
      "annotation selection 右键 选中 浮窗 批注 透明度 划词 工具 tools 提问 复制 copy",
  },
  {
    id: "settings-highlight-colors",
    tab: "reading",
    get title() {
      return t("高亮颜色");
    },
    keywords: "highlight 颜色 标注 高亮",
  },
  {
    id: "settings-reading-interface",
    tab: "reading",
    get title() {
      return t("阅读界面");
    },
    keywords:
      "阅读交互 阅读模式 图标 icon 重排 reflow 点击聚焦 focus PDF 同步滚动 synced scrolling",
  },
  {
    id: "settings-translation-display",
    tab: "reading",
    get title() {
      return t("译文", { context: "settings" });
    },
    keywords: "translation 悬停 hover 对照 公式 formula 表格 table 原图 image",
  },
  {
    id: "settings-processing",
    tab: "reading",
    get title() {
      return t("文档处理");
    },
    keywords: "processing 公式 表格 识别 翻译 并发 concurrency",
  },
  {
    id: "settings-ocr",
    tab: "reading",
    get title() {
      return t("文字识别");
    },
    keywords: "ocr 扫描 scan 识别 模型",
  },
  {
    id: "settings-gpu",
    tab: "reading",
    get title() {
      return t("GPU 加速");
    },
    keywords: "gpu 显卡 加速 acceleration webgpu cpu 解析",
  },
  {
    id: "settings-proxy",
    tab: "diagnostics",
    get title() {
      return t("代理");
    },
    keywords: "proxy 网络 端口 连接检测",
  },
  {
    id: "settings-paper-refresh",
    tab: "diagnostics",
    get title() {
      return t("刷新论文信息");
    },
    keywords: "paper refresh 元数据 作者 年份 查询",
  },
  {
    id: "settings-title-translation",
    tab: "diagnostics",
    get title() {
      return t("补译论文标题");
    },
    keywords: "标题 译名 title translation 批量",
  },
  {
    id: "settings-annotation-migration",
    tab: "diagnostics",
    get title() {
      return t("旧版批注迁移");
    },
    keywords: "迁移 migration 批注 旧版 排序",
  },
  {
    id: "settings-logs",
    tab: "diagnostics",
    get title() {
      return t("本地日志");
    },
    keywords: "log 日志 导出 诊断 diagnostic",
  },
  {
    id: "settings-library-location",
    tab: "papers",
    get title() {
      return t("书库位置");
    },
    keywords: "书库 library 目录 文件夹 迁移 硬盘",
  },
  {
    id: "settings-cite-plugin",
    tab: "papers",
    get title() {
      return t("引用插件");
    },
    keywords: "cite 引用 word 插件 plugin",
  },
  {
    id: "settings-import",
    tab: "papers",
    get title() {
      return t("导入设置");
    },
    keywords: "import 导入 自动翻译 概要 overview 补全",
  },
  {
    id: "settings-journal-rank",
    tab: "papers",
    get title() {
      return t("期刊指标");
    },
    keywords: "easyscholar 期刊 ccf sci 分区 影响因子 secretkey",
  },
  {
    id: "settings-paper-service",
    tab: "papers",
    get title() {
      return t("论文信息服务");
    },
    keywords: "paper service 信息服务 订阅 额度",
  },
];

/** Destinations whose title or keywords contain every word of the query. */
export function searchSettingsDestinations(
  query: string,
): SettingsDestination[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const matches = (text: string) => words.every((word) => text.includes(word));
  const ranked = settingsDestinations.map((destination) => ({
    destination,
    // A name or keyword hit outranks a hit on the tab it lives in.
    rank: matches(
      `${destination.title} ${destination.keywords}`.toLocaleLowerCase(),
    )
      ? 0
      : 1,
    tab: matches(settingsTabLabels[destination.tab].toLocaleLowerCase())
      ? 0
      : 1,
  }));
  return ranked
    .filter(({ rank, tab }) => rank === 0 || tab === 0)
    .sort((a, b) => a.rank - b.rank || a.tab - b.tab)
    .slice(0, 8)
    .map(({ destination }) => destination);
}
