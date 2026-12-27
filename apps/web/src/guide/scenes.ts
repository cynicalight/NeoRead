// Guide demonstrations. Each scene scripts the pointer, then draws the
// simplified interface for any moment of that script.
import { currentLanguage, t } from "../i18n";
import {
  center,
  script,
  sceneSize,
  type Frame,
  type Rect,
  type Scene,
} from "./canvas";
import {
  badge,
  button,
  callout,
  card,
  checkbox,
  checks,
  chevronRight,
  chrome,
  dialog,
  glyphs,
  input,
  libraryHeader,
  main,
  menu,
  paperRow,
  paperTitles,
  paragraph,
  providerMark,
  select,
  sidebar,
  sidebarRects,
  slider,
  sparkle,
  tabRects,
  tabs,
  toast,
  tooltip,
  wrap,
  type CheckState,
} from "./mock";

const scene = (s: Omit<Scene, "width" | "height">): Scene => ({
  ...sceneSize,
  ...s,
});

/** The paper library behind dialogs. */
function library(
  f: Frame,
  rows = paperTitles.slice(0, 4),
  shift = 0,
  active?: number,
) {
  sidebar(f);
  card(f);
  libraryHeader(f);
  rows.forEach((title, i) =>
    paperRow(
      f,
      main.y + 60 + i * 46 + shift,
      title,
      [
        "Kaplan et al. · 2020",
        "Ho et al. · 2020",
        "Brown et al. · 2020",
        "He et al. · 2016",
        "Devlin et al. · 2019",
      ][i % 5],
      { highlight: i === active ? 1 : 0 },
    ),
  );
}

// Settings dialog.
const D: Rect = { x: 92, y: 30, w: 456, h: 344 };
const settingsTabs = { x: D.x + 20, y: D.y + 46, w: 280, h: 28 };
const refreshButton = { x: D.x + D.w - 42, y: D.y + 88, w: 22, h: 22 };
const sdkSelect = { x: D.x + 20, y: D.y + 136, w: D.w - 40, h: 26 };
const cardW = (D.w - 50) / 2;
const agentCards = [0, 1, 2, 3].map((i) => ({
  x: D.x + 20 + (i % 2) * (cardW + 10),
  y: D.y + 176 + Math.floor(i / 2) * 80,
  w: cardW,
  h: 70,
}));
const providers = [
  { name: "ChatGPT", mark: "C", tint: "#10a37f" },
  { name: "Claude", mark: "*", tint: "#d97757" },
  { name: "Kimi", mark: "K", tint: "#3b3b3b" },
  { name: "API", mark: "API", tint: "#6366f1" },
];

function settingsFrame(f: Frame, title = t("设置")) {
  const { p, c } = f;
  p.text(title, D.x + 22, D.y + 25, { size: 14, weight: 600 });
  p.line(
    D.x + D.w - 24,
    D.y + 19,
    D.x + D.w - 16,
    D.y + 27,
    c.mutedForeground,
    1.3,
  );
  p.line(
    D.x + D.w - 16,
    D.y + 19,
    D.x + D.w - 24,
    D.y + 27,
    c.mutedForeground,
    1.3,
  );
}

type CardState = {
  badge?: string;
  checks?: [CheckState, CheckState];
  note?: string;
};

function agentPanel(f: Frame, sdk: string, states: CardState[]) {
  const { p, c } = f;
  settingsFrame(f);
  tabs(f, settingsTabs, ["Agent", t("显示"), t("阅读"), t("论文库")], 0);
  p.text(t("Agent 连接"), D.x + 22, D.y + 99, { size: 12, weight: 600 });
  button(f, refreshButton, "", "ghost", { icon: glyphs.refresh });
  p.text("Agent SDK", D.x + 22, D.y + 124, { size: 11.5 });
  select(f, sdkSelect, sdk);
  agentCards.forEach((r, i) => {
    const state = states[i];
    const provider = providers[i];
    p.box(r, {
      stroke: c.border,
      radius: 10,
      fill: i === 3 && f.hover(r) ? c.accent : undefined,
    });
    providerMark(f, r.x + 12, r.y + 12, provider.mark, provider.tint);
    p.text(provider.name, r.x + 42, r.y + 23, { size: 12.5, weight: 600 });
    if (state.badge) badge(f, r.x + r.w - 12, r.y + 23, state.badge);
    if (state.checks) checks(f, r.x + 14, r.y + 52, state.checks);
    if (state.note)
      p.text(state.note, r.x + 14, r.y + 52, {
        size: 10.5,
        color: c.mutedForeground,
      });
  });
}

/** Text then image checks that pass after a delay. */
function checking(
  f: Frame,
  mark: string,
  delay: number,
): [CheckState, CheckState] {
  if (!f.after(mark)) return ["passed", "passed"];
  const since = f.since(mark);
  return [
    since < delay ? "pending" : "passed",
    since < delay + 450 ? "pending" : "passed",
  ];
}

const sdkOptions = ["ChatGPT", "Claude", "Kimi", "API"];
const menuRow = (x: number, y: number, w: number, i: number) => ({
  x: x + 4,
  y: y + 4 + i * 26,
  w: w - 8,
  h: 24,
});

const detectScript = script({ x: 470, y: 250 })
  .wait(500)
  .move(sidebarRects.settings, 800)
  .click("open")
  .wait(2000)
  .move(refreshButton, 700)
  .wait(500)
  .click("recheck")
  .wait(1700)
  .move(sdkSelect, 650)
  .click("sdk")
  .wait(350)
  .move(menuRow(sdkSelect.x, sdkSelect.y + 30, sdkSelect.w, 1), 500)
  .click("pick")
  .build(1800);

const detect = scene({
  script: detectScript,
  draw(f) {
    library(f);
    const open = f.progress("open", 220);
    dialog(f, D, open, () => {
      const first = !f.after("recheck");
      const states: CardState[] = [
        {
          checks: first
            ? checking(f, "open", 900)
            : checking(f, "recheck", 700),
        },
        {
          checks: first
            ? checking(f, "open", 1300)
            : checking(f, "recheck", 900),
        },
        { badge: t("未连接") },
        { badge: t("未配置"), note: t("点击卡片配置你的 API Key") },
      ];
      agentPanel(f, f.after("pick") ? "Claude" : "ChatGPT", states);
      if (f.hover(refreshButton))
        tooltip(
          f,
          center(refreshButton).x,
          refreshButton.y - 2,
          t("重新检测 Agent"),
        );
      if (f.between("sdk", "pick"))
        menu(f, sdkSelect.x, sdkSelect.y + 30, sdkSelect.w, sdkOptions, {
          appear: f.progress("sdk", 150),
          selected: "ChatGPT",
        });
    });
  },
});

// Account connection in the NeoRead settings dialog.
interface TerminalLine {
  text: string;
  color?: string;
}

/** A dark terminal window; the block cursor follows the last line. */
function terminal(f: Frame, r: Rect, lines: TerminalLine[], focus: boolean) {
  const { p, c } = f;
  p.text(t("终端"), r.x, 36, {
    size: 11,
    weight: 600,
    color: c.mutedForeground,
  });
  p.box(r, { fill: "#18181b", radius: 10, shadow: 14 });
  p.box({ x: r.x, y: r.y, w: r.w, h: 26 }, { fill: "#27272a", radius: 10 });
  p.box({ x: r.x, y: r.y + 16, w: r.w, h: 10 }, { fill: "#27272a", radius: 0 });
  ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) =>
    p.circle(r.x + 14 + i * 13, r.y + 13, 4, color),
  );
  p.text("zsh", r.x + r.w / 2, r.y + 13, {
    size: 10.5,
    align: "center",
    color: "#a1a1aa",
  });
  lines.forEach((line, i) =>
    p.text(line.text, r.x + 14, r.y + 46 + i * 20, {
      size: 11,
      mono: true,
      color: line.color ?? "#f4f4f5",
      max: r.w - 28,
    }),
  );
  const last = lines.length - 1;
  if (focus && Math.floor(f.t / 500) % 2 === 0) {
    const x = r.x + 14 + p.measure(lines[last].text, 11, 400, true) + 2;
    p.box(
      { x, y: r.y + 39 + last * 20, w: 6, h: 14 },
      { fill: "#f4f4f5", radius: 1 },
    );
  }
}

const loginAction: Rect = { x: 226, y: 185, w: 188, h: 32 };
const login = scene({
  script: script({ x: 320, y: 340 })
    .wait(450)
    .move(loginAction, 600)
    .click("authorize")
    .wait(1400)
    .mark("connected")
    .build(1400),
  draw(f) {
    const { p, c } = f;
    chrome(f);
    p.box(
      { x: 176, y: 110, w: 288, h: 150 },
      { fill: c.popover, radius: 12, shadow: 14 },
    );
    p.text("Agent", 202, 147, { size: 15, weight: 600 });
    if (!f.after("authorize")) {
      button(f, loginAction, t("ChatGPT · 未连接"), "outline");
    } else {
      p.text(
        f.after("connected") ? t("ChatGPT 已连接") : t("请在浏览器中完成授权"),
        202,
        183,
        { size: 12, color: c.mutedForeground },
      );
      if (!f.after("connected"))
        button(f, { ...loginAction, y: 207 }, t("取消"), "outline");
    }
  },
});

const urlInput = { x: D.x + 20, y: D.y + 62, w: D.w - 40, h: 28 };
const keyInput = { x: D.x + 20, y: D.y + 98, w: D.w - 100, h: 28 };
const saveButton = { x: D.x + D.w - 72, y: D.y + 98, w: 52, h: 28 };
const apiURL = "https://api.example.com/v1";
const apiKey = "sk-4f9c2a7e1b0d";
const apiModels = ["model-pro", "model-flash", "model-vision"];

const apiScript = script({ x: 560, y: 380 })
  .wait(400)
  .move(agentCards[3], 800)
  .click("api")
  .wait(500)
  .move(urlInput, 500)
  .click("urlFocus")
  .type("url", apiURL)
  .wait(300)
  .move(keyInput, 450)
  .click("keyFocus")
  .type("key", apiKey)
  .wait(300)
  .move(saveButton, 500)
  .click("save")
  .wait(2600)
  .build(1800);

const apiScene = scene({
  script: apiScript,
  draw(f) {
    const { p, c } = f;
    library(f);
    dialog(f, D, 1, () => {
      if (!f.after("api", 120)) {
        agentPanel(f, "ChatGPT", [
          { checks: ["passed", "passed"] },
          { checks: ["passed", "passed"] },
          { badge: t("未连接") },
          { badge: t("未配置"), note: t("点击卡片配置你的 API Key") },
        ]);
        return;
      }
      p.alpha(f.progress("api", 200, 120), () => {
        settingsFrame(f, "");
        glyphs.back(f, D.x + 24, D.y + 25, c.foreground);
        p.text(t("API 配置"), D.x + 34, D.y + 25, { size: 14, weight: 600 });
        const url = f.typed(apiURL, "url");
        input(f, urlInput, url, {
          placeholder: "https://api.deepseek.com",
          focus: f.between("urlFocus", "keyFocus"),
        });
        input(f, keyInput, f.typed(apiKey, "key"), {
          placeholder: "API Key",
          focus: f.between("keyFocus", "save"),
          secret: true,
        });
        button(f, saveButton, t("保存"), "outline");
        if (!f.after("save", 300)) return;
        p.alpha(f.progress("save", 250, 300), () => {
          p.text(t("模型"), D.x + 22, D.y + 152, { size: 12, weight: 600 });
          apiModels.forEach((name, i) => {
            const y = D.y + 182 + i * 32;
            p.text(name, D.x + 22, y, { size: 11.5 });
            const since = f.since("save") - 500 - i * 350;
            const vision = i === 1 ? "failed" : "passed";
            checks(f, D.x + D.w - 175, y, [
              since < 0 ? "pending" : "passed",
              since < 450 ? "pending" : vision,
            ]);
            p.line(D.x + 20, y + 16, D.x + D.w - 20, y + 16, c.border);
          });
        });
      });
    });
  },
});

// Task models.
const modelRows = { chat: D.y + 186, translation: D.y + 222 };
const translationModel = {
  x: D.x + 64,
  y: modelRows.translation - 13,
  w: 246,
  h: 26,
};
const translationEffort = {
  x: D.x + 320,
  y: modelRows.translation - 13,
  w: D.w - 340,
  h: 26,
};
const codexModels = ["GPT-6.1-Sol", "GPT-6-Terra", "GPT-6-Luna"];
const effortOptions = ["Low", "Medium", "High"];

const modelsScript = script({ x: 560, y: 380 })
  .wait(500)
  .move(translationModel, 800)
  .click("models")
  .wait(400)
  .move(
    menuRow(translationModel.x, translationModel.y + 30, translationModel.w, 2),
    550,
  )
  .click("luna")
  .wait(500)
  .move(translationEffort, 600)
  .click("efforts")
  .wait(350)
  .move(
    menuRow(
      translationEffort.x,
      translationEffort.y + 30,
      translationEffort.w,
      0,
    ),
    450,
  )
  .click("low")
  .wait(300)
  .mark("tip")
  .wait(500)
  .mark("tipShown")
  .wait(1700)
  .build(1400);

const models = scene({
  script: modelsScript,
  still: "tipShown",
  draw(f) {
    const { p, c } = f;
    library(f);
    dialog(f, D, 1, () => {
      settingsFrame(f);
      tabs(f, settingsTabs, ["Agent", t("显示"), t("阅读"), t("论文库")], 0);
      p.text(t("Agent 连接"), D.x + 22, D.y + 99, { size: 12, weight: 600 });
      p.text("Agent SDK", D.x + 22, D.y + 124, { size: 11.5 });
      select(f, sdkSelect, "ChatGPT");
      const luna = f.after("luna");
      const low = f.after("low");
      p.text(t("问答"), D.x + 22, modelRows.chat, { size: 11.5 });
      select(f, { ...translationModel, y: modelRows.chat - 13 }, "GPT-6.1-Sol");
      select(f, { ...translationEffort, y: modelRows.chat - 13 }, "Medium");
      p.text(t("翻译"), D.x + 22, modelRows.translation, { size: 11.5 });
      select(f, translationModel, luna ? "GPT-6-Luna" : "GPT-6.1-Sol", {
        open: f.between("models", "luna"),
      });
      select(f, translationEffort, low ? "Low" : "Medium", {
        open: f.between("efforts", "low"),
      });
      paragraph(
        f,
        t(
          "问答与翻译分别使用上方模型；未指定时，问答使用主力模型，翻译使用快速模型。",
        ),
        D.x + 22,
        D.y + 306,
        D.w - 44,
        { size: 10.5, color: c.mutedForeground },
      );
      if (f.after("tip"))
        callout(
          f,
          translationModel.x + 40,
          translationModel.y + 32,
          t("翻译选最快的模型就够了"),
          f.progress("tip", 250),
        );
      if (f.between("models", "luna"))
        menu(
          f,
          translationModel.x,
          translationModel.y + 30,
          translationModel.w,
          codexModels,
          {
            appear: f.progress("models", 150),
            selected: "GPT-6.1-Sol",
          },
        );
      if (f.between("efforts", "low"))
        menu(
          f,
          translationEffort.x,
          translationEffort.y + 30,
          translationEffort.w,
          effortOptions,
          {
            appear: f.progress("efforts", 150),
            selected: "Medium",
          },
        );
    });
  },
});

// Import by link.
const I: Rect = { x: 170, y: 86, w: 300, h: 232 };
const choosePDF = { x: I.x + 18, y: I.y + 44, w: I.w - 36, h: 26 };
const refInput = { x: I.x + 18, y: I.y + 80, w: I.w - 36 - 72, h: 28 };
const importSubmit = { x: I.x + I.w - 18 - 66, y: I.y + 80, w: 66, h: 28 };
const importFolder = { x: I.x + I.w - 18 - 132, y: I.y + 118, w: 132, h: 26 };
const migrationButton = (i: number) => ({
  x: I.x + 18 + i * ((I.w - 36 + 8) / 2),
  y: I.y + 188,
  w: (I.w - 36 - 8) / 2,
  h: 26,
});
const paperURL = "https://arxiv.org/abs/1706.03762";

function importDialog(
  f: Frame,
  value: string,
  o: { focus?: boolean; busy?: boolean; appear: number },
) {
  const { p, c } = f;
  dialog(f, I, o.appear, () => {
    p.text(t("导入论文"), I.x + 18, I.y + 25, { size: 13.5, weight: 600 });
    button(f, choosePDF, t("选择 PDF 文件"), "outline", { icon: glyphs.file });
    input(f, refInput, value, {
      placeholder: t("arXiv 编号、DOI、链接或标题"),
      focus: o.focus,
    });
    if (o.busy) {
      p.box(importSubmit, { fill: c.primary, radius: 6 });
      p.alpha(0.7, () => {
        p.spinner(
          importSubmit.x + 14,
          importSubmit.y + 14,
          4,
          f.t,
          c.primaryForeground,
        );
        p.text(t("下载中"), importSubmit.x + 24, importSubmit.y + 14, {
          size: 11,
          weight: 500,
          color: c.primaryForeground,
        });
      });
    } else button(f, importSubmit, t("导入"), "primary");
    p.text(t("导入到分类"), I.x + 18, importFolder.y + 13, { size: 11.5 });
    select(f, importFolder, t("不放入分类"));
    p.line(I.x + 18, I.y + 158, I.x + I.w - 18, I.y + 158, c.border);
    p.text(t("从其他软件迁移"), I.x + 18, I.y + 174, {
      size: 10.5,
      weight: 500,
      color: c.mutedForeground,
    });
    button(f, migrationButton(0), t("从 Zotero 导入"), "outline");
    button(f, migrationButton(1), t("从 EndNote 导入"), "outline");
  });
}

/** The library with one new paper sliding in at the top. */
function libraryWithNew(f: Frame, mark: string) {
  const k = f.after(mark) ? f.progress(mark, 450) : 0;
  sidebar(f);
  card(f);
  libraryHeader(f);
  const { p } = f;
  p.ctx.save();
  p.ctx.beginPath();
  p.ctx.rect(main.x, main.y + 50, main.w, main.h - 52);
  p.ctx.clip();
  paperTitles
    .slice(0, 4)
    .forEach((title, i) =>
      paperRow(
        f,
        main.y + 60 + (i + k) * 46,
        title,
        [
          "Kaplan et al. · 2020",
          "Ho et al. · 2020",
          "Brown et al. · 2020",
          "He et al. · 2016",
        ][i],
      ),
    );
  if (k > 0)
    p.alpha(k, () =>
      paperRow(
        f,
        main.y + 60 - (1 - k) * 12,
        "Attention Is All You Need",
        "Vaswani et al. · 2017 · arXiv",
        {
          highlight:
            f.since(mark) < 2200
              ? 1
              : Math.max(0, 1 - (f.since(mark) - 2200) / 600),
        },
      ),
    );
  p.ctx.restore();
}

const linkScript = script({ x: 480, y: 300 })
  .wait(400)
  .move(sidebarRects.importButton, 800)
  .click("open")
  .wait(300)
  .move(refInput, 500)
  .click("focus")
  .type("url", paperURL)
  .wait(300)
  .move(importSubmit, 500)
  .click("submit")
  .wait(1400)
  .mark("done")
  .wait(800)
  .mark("added")
  .wait(1600)
  .build(1400);

const link = scene({
  script: linkScript,
  still: "added",
  draw(f) {
    libraryWithNew(f, "done");
    const appear = f.after("done")
      ? 1 - f.progress("done", 200)
      : f.progress("open", 220);
    importDialog(f, f.typed(paperURL, "url"), {
      appear,
      focus: f.between("focus", "submit"),
      busy: f.after("submit"),
    });
  },
});

// Import a local PDF by dragging it in.
const finder: Rect = { x: 452, y: 236, w: 172, h: 136 };
const pdfFile = { x: finder.x + 62, y: finder.y + 46, w: 48, h: 60 };
const dropPoint = { x: 380, y: 190 };

function pdfIcon(f: Frame, x: number, y: number, label = true) {
  const { p, c } = f;
  p.box(
    { x, y, w: 30, h: 38 },
    { fill: c.background, stroke: c.border, radius: 4, shadow: 4 },
  );
  p.box({ x: x + 4, y: y + 22, w: 22, h: 10 }, { fill: "#e5484d", radius: 2 });
  p.text("PDF", x + 15, y + 27.5, {
    size: 7.5,
    weight: 700,
    align: "center",
    color: "#ffffff",
  });
  if (label)
    p.text("transformer.pdf", x + 15, y + 50, {
      size: 9.5,
      align: "center",
      color: c.foreground,
    });
}

const pdfScript = script({ x: 380, y: 340 })
  .wait(400)
  .move(pdfFile, 700)
  .mark("grab")
  .wait(250)
  .move(dropPoint, 1100)
  .mark("drop")
  .wait(900)
  .mark("imported")
  .wait(1700)
  .build(1200);

const pdf = scene({
  script: pdfScript,
  still: "imported",
  draw(f) {
    const { p, c } = f;
    libraryWithNew(f, "drop");
    // The file comes from another window, which steps back after the drop.
    p.alpha(f.after("drop") ? 1 - f.progress("drop", 300, 200) : 1, () => {
      p.box(finder, {
        fill: c.popover,
        radius: 10,
        shadow: 16,
        stroke: c.border,
      });
      ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) =>
        p.circle(finder.x + 13 + i * 12, finder.y + 13, 3.5, color),
      );
      p.text(t("下载"), finder.x + finder.w / 2, finder.y + 13, {
        size: 10.5,
        weight: 600,
        align: "center",
      });
      p.line(
        finder.x,
        finder.y + 26,
        finder.x + finder.w,
        finder.y + 26,
        c.border,
      );
      pdfIcon(f, pdfFile.x + 9, pdfFile.y + 4);
    });
    if (f.between("grab", "drop"))
      p.alpha(0.75, () => pdfIcon(f, f.cursor.x - 6, f.cursor.y + 6, false));
    if (f.after("drop", 300))
      toast(
        f,
        t("已导入 1 个文件"),
        Math.min(
          f.progress("drop", 200, 300),
          1 - f.progress("drop", 300, 2300),
        ),
      );
  },
});

// Reading modes.
const modeTabs = { x: 360, y: 8, w: 222, h: 28 };
const modeLabels = () => [t("原文"), t("对照"), t("重排"), t("译文")];
const content: Rect = { x: 8, y: 44, w: 624, h: 348 };
const source =
  "The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. The best performing models also connect the encoder and decoder through an attention mechanism. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely.";
const translation =
  "主流的序列转换模型基于复杂的循环或卷积神经网络，包含编码器和解码器。表现最好的模型还通过注意力机制连接编码器与解码器。我们提出一种新的简单网络架构 Transformer，它完全基于注意力机制，彻底摒弃了循环和卷积。";

function readingToolbar(f: Frame, active: number, o: { width?: number } = {}) {
  const { p, c } = f;
  chrome(f);
  glyphs.back(f, 72, 22, c.mutedForeground);
  p.text("Attention Is All You Need", 84, 22, {
    size: 12,
    weight: 600,
    max: (o.width ?? 270) - 84,
  });
  return tabs(f, modeTabs, modeLabels(), active);
}

function sourceText(f: Frame, x: number, width: number, top = 0) {
  const { p, c } = f;
  p.text("Abstract", x, content.y + 30 + top, { size: 13, weight: 600 });
  return paragraph(f, source, x, content.y + 56 + top, width, {
    size: 11.5,
    leading: 20,
    color: c.foreground,
  });
}

function translatedText(f: Frame, x: number, width: number) {
  const { p } = f;
  p.text(t("摘要"), x, content.y + 30, { size: 13, weight: 600 });
  paragraph(f, translation, x, content.y + 56, width, {
    size: 11.5,
    leading: 20,
    weight: 600,
  });
}

const modeScript = script({ x: 470, y: 230 })
  .wait(900)
  .move(tabRects(modeTabs, 4)[1], 700)
  .click("parallel")
  .wait(1300)
  .mark("parallelShown")
  .wait(900)
  .move(tabRects(modeTabs, 4)[3], 500)
  .click("translation")
  .wait(2000)
  .move(tabRects(modeTabs, 4)[0], 500)
  .click("source")
  .wait(400)
  .build(1400);

const modes = scene({
  script: modeScript,
  still: "parallelShown",
  draw(f) {
    const { p, c } = f;
    const mode = f.after("source")
      ? 0
      : f.after("translation")
        ? 3
        : f.after("parallel")
          ? 1
          : 0;
    const changed = ["source", "translation", "parallel"].find(
      (m) => f.after(m) && f.since(m) < 260,
    );
    readingToolbar(f, mode);
    card(f, content);
    p.alpha(changed ? f.progress(changed, 260) : 1, () => {
      if (mode === 0) sourceText(f, content.x + 110, content.w - 220);
      if (mode === 3) translatedText(f, content.x + 110, content.w - 220);
      if (mode === 1) {
        const half = content.w / 2;
        sourceText(f, content.x + 26, half - 46);
        p.line(
          content.x + half,
          content.y + 16,
          content.x + half,
          content.y + content.h - 16,
          c.border,
        );
        translatedText(f, content.x + half + 20, half - 46);
      }
    });
  },
});

// AI assistant.
const page: Rect = { x: 8, y: 44, w: 410, h: 348 };
const side: Rect = { x: 426, y: 44, w: 206, h: 348 };
const textX = page.x + 28;
const textWidth = page.w - 56;
const lineY = (i: number) => page.y + 56 + i * 20;
const pageText =
  "We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely. Experiments on two machine translation tasks show these models to be superior in quality while being more parallelizable and requiring significantly less time to train.";
const selectionStart = { x: textX, y: lineY(0) };
const selectionEnd = { x: textX + textWidth, y: lineY(1) };
const toolbarRect = {
  x: textX + textWidth / 2 - 92,
  y: lineY(0) - 46,
  w: 184,
  h: 30,
};
const toolIcons = () => [
  t("高亮"),
  t("下划线"),
  t("添加批注"),
  t("提问"),
  t("问 AI"),
  t("引用到对话"),
];
const toolRect = (i: number) => ({
  x: toolbarRect.x + 6 + i * 29,
  y: toolbarRect.y + 3,
  w: 26,
  h: 24,
});
const askRect = toolRect(4);
const chatInput = {
  x: side.x + 10,
  y: side.y + side.h - 46,
  w: side.w - 20,
  h: 36,
};
const sendRect = {
  x: chatInput.x + chatInput.w - 28,
  y: chatInput.y + 7,
  w: 22,
  h: 22,
};
const question = () => t("这个结论有什么前提？");
const answers = () => [
  t(
    "这句话说明 Transformer 只依靠注意力机制建模序列关系，不再使用循环或卷积结构。依据是摘要对新架构的描述。",
  ),
  t(
    "前提是注意力足以捕捉长距离依赖；作者在两个机器翻译任务上的实验支持了这一点。",
  ),
];
const streamSpeed = 28;

const assistantScript = () =>
  script({ x: 300, y: 330 })
    .wait(400)
    .move(selectionStart, 650)
    .mark("down")
    .move(selectionEnd, 1000)
    .mark("up")
    .wait(350)
    .move(askRect, 600)
    .wait(450)
    .click("ask")
    .wait(answers()[0].length * streamSpeed + 900)
    .move(chatInput, 700)
    .click("focus")
    .type("question", question())
    .wait(250)
    .move(sendRect, 350)
    .click("send")
    .wait(answers()[1].length * streamSpeed + 1400)
    .build(1600);

interface Message {
  text: string;
  user?: boolean;
  quote?: string;
}
const messageText = { size: 10.5, leading: 16 };

function messageHeight(f: Frame, m: Message, width: number) {
  const lines = m.text
    ? wrap(f, m.text, width - 20, messageText.size).length
    : 0;
  return (m.quote ? 22 : 0) + lines * messageText.leading + 14;
}

function message(f: Frame, m: Message, x: number, y: number, width: number) {
  const { p, c } = f;
  const h = messageHeight(f, m, width);
  if (m.user) p.box({ x, y, w: width, h }, { fill: c.muted, radius: 9 });
  let top = y + 7;
  if (m.quote) {
    p.line(x + 10, top + 1, x + 10, top + 13, c.mutedForeground, 2);
    p.text(m.quote, x + 17, top + 7, {
      size: 9.5,
      color: c.mutedForeground,
      max: width - 28,
    });
    top += 22;
  }
  if (m.text)
    paragraph(f, m.text, x + 10, top + 7, width - 20, { ...messageText });
  return h;
}

const streamed = (f: Frame, text: string, mark: string) =>
  text.slice(0, Math.max(0, Math.floor((f.since(mark) - 500) / streamSpeed)));

/** Selected text grows with the pointer while dragging. */
function selection(f: Frame, lines: string[]) {
  const { p, c } = f;
  if (!f.after("down")) return;
  const done = f.after("up");
  const ends = [0, 1].map((i) => textX + p.measure(lines[i] ?? "", 11.5));
  const second = done || f.cursor.y > lineY(0) + 10;
  const spans = second
    ? [ends[0], done ? ends[1] : Math.min(ends[1], f.cursor.x)]
    : [Math.min(ends[0], Math.max(textX, f.cursor.x))];
  spans.forEach((end, i) =>
    p.box(
      {
        x: textX - 1,
        y: lineY(i) - 10,
        w: Math.max(0, end - textX + 2),
        h: 20,
      },
      {
        fill: c.dark ? "rgb(96 165 250 / 35%)" : "rgb(59 130 246 / 22%)",
        radius: 2,
      },
    ),
  );
}

function selectionToolbar(f: Frame) {
  const { p, c } = f;
  toolIcons().forEach((label, i) => {
    const r = toolRect(i);
    if (f.hover(r)) p.box(r, { fill: c.accent, radius: 5 });
    const x = r.x + r.w / 2;
    const y = r.y + r.h / 2;
    if (i === 0) {
      p.circle(x - 5, y, 3.2, "#facc15");
      p.circle(x + 1, y, 3.2, "#4ade80");
      p.circle(x + 7, y, 3.2, "#60a5fa");
    } else if (i === 1) {
      p.text("U", x, y - 1, { size: 11, weight: 600, align: "center" });
      p.line(x - 4, y + 6, x + 4, y + 6, c.foreground, 1.2);
    } else if (i === 2) glyphs.file(f, x, y, c.foreground);
    else if (i === 3)
      p.text("?", x, y, { size: 12, weight: 600, align: "center" });
    else if (i === 4) sparkle(f, x, y, 6, c.foreground);
    else p.text("“", x, y + 3, { size: 16, weight: 600, align: "center" });
  });
  toolIcons().forEach((label, i) => {
    const r = toolRect(i);
    if (f.hover(r)) tooltip(f, r.x + r.w / 2, r.y - 2, label);
  });
}

/** The reading window's title bar. */
function readerTop(f: Frame, title = "Attention Is All You Need") {
  chrome(f);
  glyphs.back(f, 72, 22, f.c.mutedForeground);
  f.p.text(title, 84, 22, { size: 12, weight: 600, max: 220 });
}

/** The Agent sidebar with its tabs. */
function assistantSide(f: Frame) {
  card(f, side);
  tabs(
    f,
    { x: side.x + 10, y: side.y + 10, w: 130, h: 26 },
    ["Agent", t("批注")],
    0,
  );
}

const sideHint = (f: Frame) =>
  paragraph(
    f,
    t("选中原文，可以翻译、解释，或引用多段文字一起讨论。"),
    side.x + 16,
    side.y + 140,
    side.w - 32,
    { size: 10.5, leading: 17, color: f.c.mutedForeground },
  );

/** The question box at the bottom of the Agent sidebar. */
function composer(
  f: Frame,
  value: string,
  o: { focus: boolean; ready: boolean },
) {
  const { p, c } = f;
  input(f, chatInput, value, { placeholder: t("向 AI 提问"), focus: o.focus });
  const s = center(sendRect);
  p.circle(s.x, s.y, 11, o.ready ? c.primary : c.muted);
  glyphs.send(f, s.x, s.y, o.ready ? c.primaryForeground : c.mutedForeground);
}

const assistant = () =>
  scene({
    script: assistantScript(),
    draw(f) {
      const { p, c } = f;
      readerTop(f);
      card(f, page);
      const lines = wrap(f, pageText, textWidth, 11.5);
      selection(f, lines);
      p.text("Abstract", textX, page.y + 30, { size: 13, weight: 600 });
      paragraph(f, pageText, textX, lineY(0), textWidth, {
        size: 11.5,
        leading: 20,
      });
      if (f.after("up") && !f.after("ask", 200))
        p.alpha(
          f.progress("up", 160) *
            (f.after("ask") ? 1 - f.progress("ask", 200) : 1),
          () => {
            p.box(toolbarRect, {
              fill: c.popover,
              radius: 8,
              shadow: 12,
              stroke: c.border,
            });
            selectionToolbar(f);
          },
        );
      assistantSide(f);
      if (!f.after("ask")) sideHint(f);
      else {
        const width = side.w - 20;
        const messages: Message[] = [
          {
            text: t("请解释这段文字的含义。"),
            user: true,
            quote: `${lines[0]} ${lines[1] ?? ""}`,
          },
          { text: streamed(f, answers()[0], "ask") },
        ];
        if (f.after("send"))
          messages.push(
            { text: question(), user: true },
            { text: streamed(f, answers()[1], "send") },
          );
        const top = side.y + 46;
        const bottom = chatInput.y - 12;
        const total = messages.reduce(
          (sum, m) => sum + messageHeight(f, m, width) + 10,
          0,
        );
        // Keep the newest text in view, as the chat scrolls.
        let y = top - Math.max(0, total - (bottom - top));
        p.ctx.save();
        p.ctx.beginPath();
        p.ctx.rect(side.x, top - 4, side.w, bottom - top + 4);
        p.ctx.clip();
        for (const m of messages)
          y += message(f, m, side.x + 10, y, width) + 10;
        p.ctx.restore();
      }
      composer(f, f.after("send") ? "" : f.typed(question(), "question"), {
        focus: f.between("focus", "send"),
        ready: f.after("question") && !f.after("send"),
      });
    },
  });

// Quoting text selections, paper figures, and Mermaid/SVG diagrams into chat.
const quoteTextY = page.y + 52;
const quoteFigure: Rect = { x: textX, y: page.y + 124, w: 264, h: 102 };
const quoteFigToolbar: Rect = {
  x: quoteFigure.x + quoteFigure.w - 58,
  y: quoteFigure.y - 28,
  w: 58,
  h: 24,
};
const quoteFigBtn: Rect = {
  x: quoteFigToolbar.x + 4,
  y: quoteFigToolbar.y + 2,
  w: 24,
  h: 20,
};
const quoteMermaid: Rect = {
  x: side.x + 10,
  y: side.y + 46,
  w: side.w - 20,
  h: 102,
};
const quoteMermaidBtn: Rect = {
  x: quoteMermaid.x + quoteMermaid.w - 42,
  y: quoteMermaid.y + 3,
  w: 18,
  h: 16,
};

const quoteSceneScript = () =>
  script({ x: 300, y: 320 })
    .wait(350)
    .move({ x: textX, y: quoteTextY }, 550)
    .mark("down")
    .move({ x: textX + 260, y: quoteTextY + 18 }, 850)
    .mark("up")
    .wait(700)
    .move({ x: quoteFigure.x + 120, y: quoteFigure.y + 50 }, 650)
    .mark("figHover")
    .wait(350)
    .move(quoteFigBtn, 450)
    .wait(400)
    .click("figQuote")
    .wait(650)
    .move(quoteMermaidBtn, 750)
    .wait(450)
    .click("mermaidQuote")
    .wait(1200)
    .build(1600);

function drawQuoteCard(
  f: Frame,
  r: Rect,
  label: string,
  excerpt: string,
  appear = 1,
) {
  const { p, c } = f;
  p.alpha(appear, () => {
    p.box(r, {
      fill: c.muted,
      radius: 7,
      stroke: c.border,
    });
    p.box(
      { x: r.x + 6, y: r.y + 6, w: 2.5, h: r.h - 12 },
      { fill: c.primary, radius: 1.25 },
    );
    p.text(label, r.x + 14, r.y + 11, {
      size: 8.5,
      weight: 600,
      color: c.mutedForeground,
      max: r.w - 22,
    });
    p.text(excerpt, r.x + 14, r.y + 24, {
      size: 9.5,
      color: c.foreground,
      max: r.w - 22,
    });
  });
}

const quote = () =>
  scene({
    script: quoteSceneScript(),
    draw(f) {
      const { p, c } = f;
      readerTop(f);
      card(f, page);
      const lines = wrap(f, pageText, textWidth, 11).slice(0, 2);
      if (f.after("down")) {
        const done = f.after("up");
        const ends = [0, 1].map((i) => textX + p.measure(lines[i] ?? "", 11));
        const second = done || f.cursor.y > quoteTextY + 10;
        const spans = second
          ? [ends[0], done ? ends[1] : Math.min(ends[1], f.cursor.x)]
          : [Math.min(ends[0], Math.max(textX, f.cursor.x))];
        spans.forEach((end, i) =>
          p.box(
            {
              x: textX - 1,
              y: quoteTextY + i * 18 - 9,
              w: Math.max(0, end - textX + 2),
              h: 18,
            },
            {
              fill: c.dark ? "rgb(96 165 250 / 35%)" : "rgb(59 130 246 / 22%)",
              radius: 2,
            },
          ),
        );
      }
      p.text("Abstract", textX, page.y + 28, { size: 12.5, weight: 600 });
      lines.forEach((line, i) =>
        p.text(line, textX, quoteTextY + i * 18, { size: 11 }),
      );

      // Left figure block with hover outline and quote button.
      const figHovered = f.after("figHover") && !f.after("figQuote", 280);
      p.box(quoteFigure, {
        fill: c.dark ? "#262426" : "#fafafa",
        radius: 6,
        stroke: figHovered ? c.ring : c.border,
        line: figHovered ? 1.5 : 1,
      });
      const chartX = quoteFigure.x + 22;
      const chartY = quoteFigure.y + 14;
      const chartH = 60;
      p.line(chartX, chartY, chartX, chartY + chartH, c.mutedForeground, 1);
      p.line(
        chartX,
        chartY + chartH,
        chartX + 196,
        chartY + chartH,
        c.mutedForeground,
        1,
      );
      [0.45, 0.72, 0.94, 0.62, 0.85].forEach((v, i) =>
        p.box(
          {
            x: chartX + 14 + i * 34,
            y: chartY + chartH * (1 - v),
            w: 18,
            h: chartH * v,
          },
          { fill: ["#3b82f6", "#f97316", "#22c55e"][i % 3], radius: 2 },
        ),
      );
      p.text(
        "Figure 3: Training cost",
        quoteFigure.x + 12,
        quoteFigure.y + quoteFigure.h - 12,
        { size: 9, color: c.mutedForeground },
      );
      if (figHovered) {
        const appear =
          f.progress("figHover", 180) *
          (f.after("figQuote") ? 1 - f.progress("figQuote", 280) : 1);
        p.alpha(appear, () => {
          p.box(quoteFigToolbar, {
            fill: c.popover,
            radius: 7,
            shadow: 10,
            stroke: c.border,
          });
          if (f.hover(quoteFigBtn))
            p.box(quoteFigBtn, { fill: c.accent, radius: 5 });
          p.text(
            "“",
            quoteFigBtn.x + quoteFigBtn.w / 2,
            quoteFigBtn.y + quoteFigBtn.h / 2 + 3,
            { size: 15, weight: 600, align: "center" },
          );
          sparkle(
            f,
            quoteFigToolbar.x + 42,
            quoteFigToolbar.y + quoteFigToolbar.h / 2,
            5.5,
            c.foreground,
          );
          if (f.hover(quoteFigBtn))
            tooltip(
              f,
              quoteFigBtn.x + quoteFigBtn.w / 2,
              quoteFigBtn.y - 2,
              t("引用到对话"),
            );
        });
      }

      // Right Agent sidebar with a rendered Mermaid flowchart block.
      assistantSide(f);
      p.box(quoteMermaid, {
        fill: c.dark ? "rgb(255 255 255 / 4%)" : "rgb(0 0 0 / 2.5%)",
        radius: 8,
        stroke: c.border,
      });
      p.line(
        quoteMermaid.x,
        quoteMermaid.y + 22,
        quoteMermaid.x + quoteMermaid.w,
        quoteMermaid.y + 22,
        c.border,
        1,
      );
      p.text("mermaid", quoteMermaid.x + 8, quoteMermaid.y + 11, {
        size: 8.5,
        color: c.mutedForeground,
      });
      if (f.hover(quoteMermaidBtn))
        p.box(quoteMermaidBtn, { fill: c.accent, radius: 4 });
      p.text(
        "“",
        quoteMermaidBtn.x + quoteMermaidBtn.w / 2,
        quoteMermaidBtn.y + quoteMermaidBtn.h / 2 + 3,
        { size: 13, weight: 600, align: "center" },
      );
      glyphs.file(
        f,
        quoteMermaid.x + quoteMermaid.w - 13,
        quoteMermaid.y + 11,
        c.mutedForeground,
      );
      if (f.hover(quoteMermaidBtn))
        tooltip(
          f,
          quoteMermaidBtn.x + quoteMermaidBtn.w / 2,
          quoteMermaidBtn.y - 2,
          t("引用到对话"),
        );

      const nodeY = quoteMermaid.y + 48;
      const nodes = ["Input", "Enc", "Dec"];
      nodes.forEach((label, i) => {
        const nx = quoteMermaid.x + 12 + i * 58;
        p.box(
          { x: nx, y: nodeY, w: 46, h: 24 },
          { fill: c.background, radius: 5, stroke: c.border },
        );
        p.text(label, nx + 23, nodeY + 12, {
          size: 9,
          weight: 500,
          align: "center",
        });
        if (i < nodes.length - 1) {
          const ax = nx + 48;
          p.line(ax, nodeY + 12, ax + 8, nodeY + 12, c.mutedForeground, 1.2);
          p.line(ax + 5, nodeY + 9, ax + 8, nodeY + 12, c.mutedForeground, 1.2);
          p.line(ax + 5, nodeY + 15, ax + 8, nodeY + 12, c.mutedForeground, 1.2);
        }
      });

      // Live quote cards and attached figure pill above the composer.
      let stackBottom = chatInput.y - 6;
      if (f.after("figQuote")) {
        const pill: Rect = {
          x: chatInput.x,
          y: stackBottom - 22,
          w: 94,
          h: 22,
        };
        p.alpha(f.progress("figQuote", 220), () => {
          p.box(pill, { fill: c.muted, radius: 6, stroke: c.border });
          p.box(
            { x: pill.x + 6, y: pill.y + 5, w: 12, h: 12 },
            { fill: "#3b82f6", radius: 2 },
          );
          p.text("Figure 3", pill.x + 23, pill.y + 11, {
            size: 9,
            weight: 500,
          });
        });
        stackBottom = pill.y - 6;
      }
      if (f.after("mermaidQuote")) {
        drawQuoteCard(
          f,
          { x: chatInput.x, y: stackBottom - 34, w: chatInput.w, h: 34 },
          t("Mermaid 图表"),
          "Input → Enc → Dec",
          f.progress("mermaidQuote", 220),
        );
      } else if (f.after("up")) {
        drawQuoteCard(
          f,
          { x: chatInput.x, y: stackBottom - 34, w: chatInput.w, h: 34 },
          t("选区引用"),
          lines[0] ?? "",
          f.progress("up", 220),
        );
      }

      composer(f, "", {
        focus: f.after("mermaidQuote"),
        ready: f.after("up"),
      });
    },
  });

// Agent activity, as the sidebar shows it while a model reads.
function notice(f: Frame, text: string, y: number, appear = 1) {
  const { p, c } = f;
  const x = side.x + 14;
  p.alpha(appear, () => {
    glyphs.book(f, x + 5, y, c.mutedForeground);
    paragraph(f, text, x + 18, y, side.w - 46, {
      size: 10,
      leading: 15,
      color: c.mutedForeground,
    });
  });
}

/** A clickable source under an answer. */
function sourceCard(f: Frame, r: Rect, label: string, excerpt: string) {
  const { p, c } = f;
  p.box(r, {
    fill: f.hover(r) ? c.accent : c.background,
    stroke: c.border,
    radius: 8,
  });
  p.text(t("引用原文 · {{label}}", { label }), r.x + 10, r.y + 14, {
    size: 9.5,
    weight: 500,
    color: c.mutedForeground,
    max: r.w - 34,
  });
  glyphs.external(f, r.x + r.w - 14, r.y + 14, c.mutedForeground);
  p.text(excerpt, r.x + 10, r.y + 32, { size: 10, max: r.w - 20 });
}

const answerText = (f: Frame, text: string, y: number) =>
  paragraph(f, text, side.x + 14, y, side.w - 28, messageText);

// The agent searches and reads the document on its own.
const researchQuestion = () => t("作者用了哪些正则化方法？");
const researchSteps = () => [
  t("正在查看文档目录 · 定位相关章节"),
  t("正在检索“regularization” · 查找相关原文"),
  t("正在阅读 5.4 Regularization · 阅读章节原文"),
];
const researchAnswer = () =>
  t(
    "作者用了两种正则化：对每个子层的输出和嵌入求和施加残差 Dropout，比例为 0.1；训练时再使用 0.1 的标签平滑。",
  );
const regularization =
  "Residual Dropout. We apply dropout to the output of each sub-layer, before it is added to the sub-layer input and normalized. In addition, we apply dropout to the sums of the embeddings and the positional encodings. Label Smoothing. During training, we employed label smoothing of value 0.1.";
const answerTop = side.y + 92;
const researchCard = { x: side.x + 10, y: side.y + 200, w: side.w - 20, h: 46 };

const researchScript = () =>
  script({ x: 300, y: 330 })
    .wait(400)
    .move(chatInput, 700)
    .click("focus")
    .type("question", researchQuestion())
    .wait(250)
    .move(sendRect, 400)
    .click("send")
    .wait(300)
    .mark("step0")
    .wait(1200)
    .mark("step1")
    .wait(1200)
    .mark("step2")
    .wait(1200)
    .mark("answer")
    .wait(researchAnswer().length * streamSpeed + 700)
    .mark("sources")
    .wait(400)
    .move(researchCard, 700)
    .wait(300)
    .click("jump")
    .wait(2400)
    .build(1400);

const research = () =>
  scene({
    script: researchScript(),
    draw(f) {
      const { p, c } = f;
      readerTop(f);
      card(f, page);
      const jumped = f.after("jump");
      p.alpha(jumped ? f.progress("jump", 300) : 1, () => {
        if (!jumped) {
          p.text("Abstract", textX, page.y + 30, { size: 13, weight: 600 });
          paragraph(f, pageText, textX, lineY(0), textWidth, {
            size: 11.5,
            leading: 20,
          });
          return;
        }
        p.text("5.4 Regularization", textX, page.y + 30, {
          size: 13,
          weight: 600,
        });
        // The source block flashes after the jump.
        const lines = wrap(f, regularization, textWidth, 11.5).length;
        p.alpha(
          f.since("jump") < 300
            ? f.progress("jump", 300)
            : 1 - f.progress("jump", 900, 1300),
          () =>
            p.box(
              {
                x: textX - 8,
                y: lineY(0) - 14,
                w: textWidth + 16,
                h: lines * 20 + 8,
              },
              {
                fill: c.dark
                  ? "rgb(250 204 21 / 22%)"
                  : "rgb(250 204 21 / 30%)",
                radius: 6,
              },
            ),
        );
        paragraph(f, regularization, textX, lineY(0), textWidth, {
          size: 11.5,
          leading: 20,
        });
      });
      assistantSide(f);
      if (!f.after("send")) sideHint(f);
      else {
        message(
          f,
          { text: researchQuestion(), user: true },
          side.x + 10,
          side.y + 46,
          side.w - 20,
        );
        const text = f.after("answer")
          ? streamed(f, researchAnswer(), "answer")
          : "";
        const step = ["step2", "step1", "step0"].find((m) => f.after(m));
        if (text) answerText(f, text, answerTop);
        else if (step)
          notice(
            f,
            researchSteps()[Number(step.slice(4))],
            answerTop,
            f.progress(step, 200),
          );
        if (f.after("sources"))
          p.alpha(f.progress("sources", 250), () =>
            sourceCard(
              f,
              researchCard,
              "5.4 Regularization",
              "We apply dropout to the output of each sub-layer…",
            ),
          );
      }
      composer(
        f,
        f.after("send") ? "" : f.typed(researchQuestion(), "question"),
        {
          focus: f.between("focus", "send"),
          ready: f.after("question") && !f.after("send"),
        },
      );
    },
  });

// A PDF page, drawn in the given ink so reading themes can recolor it.
interface Ink {
  paper: string;
  text: string;
  bar: string;
}
const lightInk: Ink = { paper: "#ffffff", text: "#27272a", bar: "#d4d4d8" };

/** Paints a PDF page and returns where its table sits. */
function pdfPage(f: Frame, r: Rect, ink: Ink) {
  const { p } = f;
  p.box(r, { fill: ink.paper, radius: 3, shadow: 8 });
  const x = r.x + 20;
  const w = r.w - 40;
  p.bars({ x, y: r.y + 20, w, h: 0 }, [1, 0.95, 0.98, 0.62], {
    color: ink.bar,
    gap: 10,
    height: 4,
  });
  // A figure keeps its colors in every theme.
  const fig = { x: x + 8, y: r.y + 66, w: w * 0.6, h: 64 };
  p.line(fig.x, fig.y, fig.x, fig.y + fig.h, ink.text, 1);
  p.line(fig.x, fig.y + fig.h, fig.x + fig.w, fig.y + fig.h, ink.text, 1);
  [0.45, 0.7, 0.95, 0.6, 0.85].forEach((v, i) =>
    p.box(
      {
        x: fig.x + 10 + i * 24,
        y: fig.y + fig.h * (1 - v),
        w: 14,
        h: fig.h * v,
      },
      { fill: ["#3b82f6", "#f97316", "#22c55e"][i % 3], radius: 1.5 },
    ),
  );
  p.text("Figure 3: Training cost", x, fig.y + fig.h + 14, {
    size: 8,
    color: ink.text,
  });
  const table = { x, y: r.y + 172, w, h: 82 };
  p.text("Table 2: BLEU scores", x, table.y - 8, { size: 8, color: ink.text });
  p.line(x, table.y, x + w, table.y, ink.text, 1);
  p.line(x, table.y + 16, x + w, table.y + 16, ink.text, 0.6);
  p.line(x, table.y + table.h, x + w, table.y + table.h, ink.text, 1);
  [0, 1, 2, 3, 4].forEach((row) =>
    [0.4, 0.2, 0.2].forEach((cell, col) =>
      p.box(
        {
          x: x + [0, 0.5, 0.75][col] * w,
          y: table.y + 6 + row * 15 + (row ? 2 : 0),
          w: w * cell * (row === 4 && col ? 0.8 : 0.7),
          h: 4,
        },
        { fill: row === 4 || !row ? ink.text : ink.bar, radius: 2 },
      ),
    ),
  );
  p.bars({ x, y: r.y + 272, w, h: 0 }, [1, 0.92, 0.97, 0.5], {
    color: ink.bar,
    gap: 10,
    height: 4,
  });
  p.text("8", r.x + r.w / 2, r.y + r.h - 10, {
    size: 8,
    align: "center",
    color: ink.text,
  });
  return table;
}

// The model looks at the page image, and its thinking folds away.
const tableQuestion = () => t("表 2 说明了什么？");
const tableThinking = () =>
  t(
    "问题针对表 2 的数值，解析出的正文可能丢失表格结构，先查看第 8 页原图再核对。",
  );
const tableAnswer = () =>
  t(
    "表 2 显示 Transformer (big) 在英德和英法翻译上分别达到 28.4 和 41.8 BLEU，超过此前所有模型，训练成本却低一个数量级以上。",
  );
const paper: Rect = { x: page.x + 80, y: page.y + 10, w: 250, h: 328 };
const thinkingToggle = { x: side.x + 10, y: side.y + 84, w: 96, h: 22 };

const pagesScript = () =>
  script({ x: 300, y: 330 })
    .wait(400)
    .move(chatInput, 700)
    .click("focus")
    .type("question", tableQuestion())
    .wait(250)
    .move(sendRect, 400)
    .click("send")
    .wait(300)
    .mark("thinking")
    .wait(1300)
    .mark("viewing")
    .wait(1900)
    .mark("answer")
    .wait(tableAnswer().length * streamSpeed + 800)
    .move(thinkingToggle, 700)
    .click("expand")
    .wait(2600)
    .build(1400);

const pages = () =>
  scene({
    script: pagesScript(),
    draw(f) {
      const { p, c } = f;
      readerTop(f);
      card(f, page);
      const table = pdfPage(f, paper, lightInk);
      const text = f.after("answer")
        ? streamed(f, tableAnswer(), "answer")
        : "";
      if (f.after("viewing") && !text) {
        // The page image is being read: outline it and sweep over the table.
        const k = ((f.since("viewing") % 1400) / 1400) * 1.2;
        p.alpha(f.progress("viewing", 250), () => {
          p.box(
            { x: paper.x - 4, y: paper.y - 4, w: paper.w + 8, h: paper.h + 8 },
            { stroke: c.ring, radius: 6, line: 2 },
          );
          p.box(
            {
              x: table.x - 6,
              y: table.y - 16 + Math.min(1, k) * (table.h + 4),
              w: table.w + 12,
              h: 18,
            },
            {
              fill: c.dark ? "rgb(96 165 250 / 25%)" : "rgb(59 130 246 / 16%)",
              radius: 3,
            },
          );
        });
      }
      assistantSide(f);
      if (!f.after("send")) sideHint(f);
      else {
        message(
          f,
          { text: tableQuestion(), user: true },
          side.x + 10,
          side.y + 46,
          side.w - 20,
        );
        let y = thinkingToggle.y + 34;
        if (f.after("thinking")) {
          const r = thinkingToggle;
          const open = f.after("expand");
          if (f.hover(r)) p.box(r, { fill: c.accent, radius: 6 });
          if (open) p.chevron(r.x + 10, r.y + 11, 7, c.mutedForeground);
          else chevronRight(f, r.x + 10, r.y + 11, c.mutedForeground);
          p.text(text ? t("思考过程") : t("正在思考…"), r.x + 22, r.y + 11, {
            size: 10.5,
            color: c.mutedForeground,
          });
          if (open)
            p.alpha(f.progress("expand", 220), () => {
              const end = paragraph(
                f,
                tableThinking(),
                side.x + 22,
                y - 4,
                side.w - 40,
                { size: 10, leading: 15, color: c.mutedForeground },
              );
              p.line(side.x + 14, y - 11, side.x + 14, end - 8, c.border, 2);
              y = end + 6;
            });
        }
        if (text) answerText(f, text, y);
        else if (f.after("viewing"))
          notice(
            f,
            t("正在查看第 8 页图像 · 核对图表、公式与版面"),
            y,
            f.progress("viewing", 200),
          );
      }
      composer(f, f.after("send") ? "" : f.typed(tableQuestion(), "question"), {
        focus: f.between("focus", "send"),
        ready: f.after("question") && !f.after("send"),
      });
    },
  });

// Document overview.
const overviewButton = { x: 598, y: 11, w: 24, h: 22 };
const O: Rect = { x: 110, y: 40, w: 420, h: 334 };
const generateButton = { x: O.x + O.w - 112, y: O.y + 64, w: 92, h: 26 };
const overviewSummary = () =>
  t(
    "论文提出完全基于注意力机制的 Transformer，用多头自注意力取代循环和卷积，在机器翻译上以更低的训练成本取得更好的结果。",
  );
const overviewFindings = () => [
  t("英德翻译 28.4 BLEU，英法翻译 41.8 BLEU"),
  t("8 张 P100 训练 3.5 天，成本低于此前模型"),
  t("同一架构可迁移到英语成分句法分析"),
];

const overviewScript = script({ x: 420, y: 300 })
  .wait(400)
  .move(overviewButton, 800)
  .wait(500)
  .click("open")
  .wait(500)
  .move(generateButton, 600)
  .click("generate")
  .wait(2200)
  .mark("done")
  .wait(3000)
  .build(1400);

const overview = scene({
  script: overviewScript,
  draw(f) {
    const { p, c } = f;
    readerTop(f);
    button(f, overviewButton, "", "ghost", { icon: glyphs.book });
    card(f, content);
    sourceText(f, content.x + 110, content.w - 220);
    if (f.hover(overviewButton) && !f.after("open"))
      tooltip(
        f,
        center(overviewButton).x - 14,
        overviewButton.y + 46,
        t("文档概要"),
      );
    dialog(f, O, f.progress("open", 220), () => {
      glyphs.book(f, O.x + 26, O.y + 25, c.foreground);
      p.text(t("文档概要"), O.x + 38, O.y + 25, { size: 14, weight: 600 });
      p.text("Attention Is All You Need", O.x + 20, O.y + 46, {
        size: 10.5,
        color: c.mutedForeground,
      });
      const running = f.between("generate", "done");
      const done = f.after("done");
      const status = done
        ? t("概要已生成")
        : running
          ? t("正在生成概要…")
          : t("尚未生成概要");
      p.text(status, O.x + 20, generateButton.y + 13, {
        size: 10.5,
        color: c.mutedForeground,
      });
      if (running) {
        p.box(generateButton, {
          fill: c.background,
          stroke: c.border,
          radius: 6,
        });
        p.spinner(
          generateButton.x + 18,
          generateButton.y + 13,
          4.5,
          f.t,
          c.mutedForeground,
        );
        p.text(t("取消"), generateButton.x + 32, generateButton.y + 13, {
          size: 11.5,
          weight: 500,
        });
      } else
        button(
          f,
          generateButton,
          done ? t("重新生成") : t("生成概要"),
          "outline",
          {
            icon: glyphs.refresh,
          },
        );
      if (!done) return;
      p.alpha(f.progress("done", 350), () => {
        let y = paragraph(f, overviewSummary(), O.x + 20, O.y + 114, O.w - 40, {
          size: 11.5,
          leading: 20,
        });
        p.text(t("主要内容"), O.x + 20, y + 10, { size: 11.5, weight: 600 });
        y += 34;
        overviewFindings().forEach((line, i) => {
          p.circle(O.x + 26, y + i * 20, 1.8, c.mutedForeground);
          p.text(line, O.x + 34, y + i * 20, { size: 11, max: O.w - 54 });
        });
        y += overviewFindings().length * 20 + 6;
        p.text(t("原文术语"), O.x + 20, y, { size: 11.5, weight: 600 });
        p.text(
          "Transformer · Multi-Head Attention · Positional Encoding",
          O.x + 20,
          y + 22,
          { size: 11, color: c.mutedForeground, max: O.w - 40 },
        );
      });
    });
  },
});

// Zotero migration.
const zoteroButton = migrationButton(0);
const Z: Rect = { x: 96, y: 30, w: 448, h: 340 };
const scanButton = { x: Z.x + 18, y: Z.y + 178, w: 96, h: 28 };
const selectAll = { x: Z.x + Z.w - 18 - 84, y: Z.y + 84, w: 84, h: 24 };
const importSelected = { x: Z.x + Z.w - 18 - 112, y: Z.y + 298, w: 112, h: 28 };
const zoteroItems = () => [
  { title: "Attention Is All You Need", meta: t("语言模型 · 3 条批注") },
  {
    title: "Denoising Diffusion Probabilistic Models",
    meta: t("生成模型 · 1 条笔记"),
  },
  {
    title: "Scaling Laws for Neural Language Models",
    meta: t("语言模型 · 标签 2"),
  },
  {
    title: "A Survey of Large Language Models",
    meta: t("语言模型"),
    missing: true,
  },
];

const zoteroScript = script({ x: 480, y: 300 })
  .wait(400)
  .move(sidebarRects.importButton, 800)
  .click("open")
  .wait(300)
  .move(zoteroButton, 600)
  .click("zotero")
  .wait(500)
  .move(scanButton, 700)
  .click("scan")
  .wait(1000)
  .mark("scanned")
  .wait(500)
  .move(selectAll, 600)
  .click("selectAll")
  .wait(400)
  .move(importSelected, 600)
  .click("import")
  .wait(1800)
  .mark("finished")
  .wait(1600)
  .build(1400);

function zoteroRows(f: Frame) {
  const { p, c, t: time } = f;
  const ready = zoteroItems().filter((item) => !item.missing).length;
  p.text(
    t("共 {{total}} 条记录 · {{ready}} 条可导入", {
      total: zoteroItems().length,
      ready,
    }),
    Z.x + 20,
    Z.y + 96,
    {
      size: 10.5,
      color: c.mutedForeground,
    },
  );
  button(f, selectAll, t("全选可导入"), "ghost", { size: 10.5 });
  const checked = f.after("selectAll");
  zoteroItems().forEach((item, i) => {
    const y = Z.y + 114 + i * 44;
    const r = { x: Z.x + 18, y, w: Z.w - 36, h: 40 };
    p.box(r, { stroke: c.border, radius: 8 });
    checkbox(f, r.x + 16, y + 20, checked && !item.missing, item.missing);
    p.text(item.title, r.x + 32, y + 14, {
      size: 11.5,
      weight: 500,
      max: r.w - 120,
    });
    p.text(item.meta, r.x + 32, y + 29, {
      size: 10,
      color: c.mutedForeground,
    });
    const right = r.x + r.w - 12;
    if (item.missing) {
      p.text(t("无 PDF"), right, y + 20, {
        size: 10.5,
        align: "right",
        color: c.mutedForeground,
      });
      return;
    }
    const since = f.after("import") ? f.since("import") - 300 - i * 450 : -1;
    if (since >= 450) {
      p.checkCircle(right - 48, y + 20, 11, c.success);
      p.text(t("已导入"), right, y + 20, { size: 10.5, align: "right" });
    } else if (since >= 0) {
      p.spinner(right - 48, y + 20, 4.5, time, c.mutedForeground);
      p.text(t("导入中"), right, y + 20, {
        size: 10.5,
        align: "right",
        color: c.mutedForeground,
      });
    } else
      p.text(t("可导入"), right, y + 20, {
        size: 10.5,
        align: "right",
        color: c.mutedForeground,
      });
  });
  button(f, { x: Z.x + 18, y: importSelected.y, w: 84, h: 28 }, t("导出报告"));
  button(f, { x: Z.x + 110, y: importSelected.y, w: 84, h: 28 }, t("重新扫描"));
  button(
    f,
    importSelected,
    f.after("finished")
      ? t("完成")
      : t("导入选中 {{count}} 条", { count: checked ? ready : 0 }),
    "primary",
  );
}

const zotero = scene({
  script: zoteroScript,
  still: "finished",
  draw(f) {
    const { p, c } = f;
    library(f);
    const choosing = f.after("open") && !f.after("zotero", 200);
    if (choosing)
      importDialog(f, "", {
        appear: f.after("zotero")
          ? 1 - f.progress("zotero", 200)
          : f.progress("open", 220),
      });
    dialog(f, Z, f.progress("zotero", 220, 120), () => {
      p.text(t("从 Zotero 导入"), Z.x + 20, Z.y + 25, {
        size: 14,
        weight: 600,
      });
      paragraph(
        f,
        t(
          "复制本机 PDF、论文信息、分类、标签、笔记和可转换的批注。Zotero 原数据保持不变。",
        ),
        Z.x + 20,
        Z.y + 50,
        Z.w - 40,
        { size: 10.5, leading: 16, color: c.mutedForeground },
      );
      if (f.after("scanned")) {
        p.alpha(f.progress("scanned", 250), () => zoteroRows(f));
        return;
      }
      p.text(t("Zotero 资料目录"), Z.x + 20, Z.y + 102, {
        size: 11.5,
        weight: 500,
      });
      input(
        f,
        { x: Z.x + 18, y: Z.y + 114, w: Z.w - 36 - 84, h: 28 },
        "~/Zotero",
      );
      button(
        f,
        { x: Z.x + Z.w - 18 - 76, y: Z.y + 114, w: 76, h: 28 },
        t("选择…"),
      );
      p.text(
        t("先下载所需附件，再完全退出 Zotero 后扫描。"),
        Z.x + 20,
        Z.y + 160,
        {
          size: 10,
          color: c.mutedForeground,
        },
      );
      if (f.after("scan")) {
        p.box(scanButton, { fill: c.primary, radius: 6 });
        p.alpha(0.7, () => {
          p.spinner(
            scanButton.x + 22,
            scanButton.y + 14,
            4,
            f.t,
            c.primaryForeground,
          );
          p.text(t("扫描中"), scanButton.x + 34, scanButton.y + 14, {
            size: 11,
            weight: 500,
            color: c.primaryForeground,
          });
        });
      } else button(f, scanButton, t("扫描资料库"), "primary");
    });
  },
});

// NeoRead Connector in Chrome.
const browserBar = 40;
const extensionButton = { x: 594, y: 17, w: 24, h: 24 };
const P: Rect = { x: 392, y: 46, w: 232, h: 306 };
const folderInput = { x: P.x + 14, y: P.y + 136, w: P.w - 28, h: 26 };
const tagInput = { x: P.x + 14, y: P.y + 190, w: P.w - 28, h: 26 };
const collectButton = { x: P.x + 14, y: P.y + P.h - 44, w: P.w - 28, h: 30 };

const connectorScript = () =>
  script({ x: 300, y: 300 })
    .wait(400)
    .move(extensionButton, 800)
    .click("open")
    .wait(500)
    .move(folderInput, 600)
    .click("folderFocus")
    .type("folder", t("语言模型"))
    .wait(300)
    .move(collectButton, 600)
    .click("save")
    .wait(1300)
    .mark("saved")
    .wait(2200)
    .build(1400);

const connector = () =>
  scene({
    script: connectorScript(),
    draw(f) {
      const { p, c } = f;
      const browser = { x: 8, y: 8, w: 624, h: 384 };
      p.box(browser, { fill: c.background, radius: 10, shadow: 14 });
      p.box({ ...browser, h: browserBar }, { fill: c.muted, radius: 10 });
      p.box(
        { x: browser.x, y: browser.y + browserBar - 10, w: browser.w, h: 10 },
        { fill: c.muted, radius: 0 },
      );
      ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) =>
        p.circle(24 + i * 14, 29, 4.5, color),
      );
      glyphs.back(f, 84, 29, c.mutedForeground);
      p.box(
        { x: 104, y: 18, w: 470, h: 22 },
        { fill: c.background, stroke: c.border, radius: 11 },
      );
      p.text("arxiv.org/abs/1706.03762", 118, 29, {
        size: 11,
        color: c.mutedForeground,
      });
      button(f, extensionButton, "", "ghost", {
        icon: (g, x, y) => providerMark(g, x - 9, y - 9, "R", "#2b2b2b"),
      });
      // The paper page.
      const left = 40;
      p.text("Computer Science > Computation and Language", left, 72, {
        size: 10,
        color: c.mutedForeground,
      });
      p.text("Attention Is All You Need", left, 102, { size: 19, weight: 600 });
      p.text(
        "Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit, …",
        left,
        128,
        {
          size: 11,
          color: c.mutedForeground,
          max: 340,
        },
      );
      p.text("Abstract", left, 162, { size: 12.5, weight: 600 });
      paragraph(f, source, left, 186, 330, { size: 10.5, leading: 18 });
      button(f, { x: left, y: 330, w: 84, h: 26 }, "View PDF", "outline");
      if (!f.after("open")) return;
      p.alpha(f.progress("open", 180), () => {
        p.box(P, { fill: c.popover, radius: 10, shadow: 18, stroke: c.border });
        p.text("NeoRead Connector", P.x + 14, P.y + 24, {
          size: 13,
          weight: 600,
        });
        p.text(t("保存当前页面的 PDF 论文。"), P.x + 14, P.y + 46, {
          size: 10.5,
          color: c.mutedForeground,
        });
        const item = { x: P.x + 14, y: P.y + 60, w: P.w - 28, h: 46 };
        p.box(item, { stroke: c.border, radius: 8 });
        checkbox(f, item.x + 16, item.y + 23, true);
        p.text("Attention Is All You Need", item.x + 32, item.y + 16, {
          size: 11,
          weight: 600,
          max: item.w - 42,
        });
        p.text(t("已发现 PDF"), item.x + 32, item.y + 32, {
          size: 9.5,
          color: c.mutedForeground,
        });
        p.text(t("分类"), P.x + 14, folderInput.y - 10, {
          size: 10.5,
          weight: 500,
        });
        input(f, folderInput, f.typed(t("语言模型"), "folder"), {
          placeholder: t("可选"),
          focus: f.between("folderFocus", "save"),
        });
        p.text(t("标签"), P.x + 14, tagInput.y - 10, {
          size: 10.5,
          weight: 500,
        });
        input(f, tagInput, "", { placeholder: t("用逗号分隔，可选") });
        if (f.after("saved"))
          p.alpha(f.progress("saved", 250), () => {
            p.checkCircle(P.x + 20, P.y + 236, 11, c.success);
            p.text(t("已收录 1 篇，失败 0 篇"), P.x + 32, P.y + 236, {
              size: 10.5,
              weight: 500,
            });
          });
        else
          paragraph(
            f,
            t("首次收录时，浏览器会请求网站访问权限。"),
            P.x + 14,
            P.y + 236,
            P.w - 28,
            { size: 9.5, leading: 14, color: c.mutedForeground },
          );
        button(
          f,
          collectButton,
          f.between("save", "saved")
            ? t("正在处理…")
            : t("收录 1 篇到 NeoRead"),
          "primary",
        );
      });
    },
  });

// Journal ranks.
type Tone = "high" | "mid";
const toneColors: Record<Tone, { tint: string; light: string; dark: string }> =
  {
    high: { tint: "rgb(178 84 216 / 24%)", light: "#762994", dark: "#e6afea" },
    mid: { tint: "rgb(141 106 210 / 22%)", light: "#60419c", dark: "#c5b3ed" },
  };
const rankedPapers = (): {
  title: string;
  meta: string;
  ranks: [string, Tone][];
}[] => [
  {
    title: "Attention Is All You Need",
    meta: "Vaswani et al. · NeurIPS 2017",
    ranks: [["CCF A", "high"]],
  },
  {
    title: "Highly accurate protein structure prediction with AlphaFold",
    meta: "Jumper et al. · Nature 2021",
    ranks: [
      ["SCI Q1", "high"],
      [t("中科院 1区"), "high"],
      ["IF 50.5", "high"],
    ],
  },
  {
    title: "Deep Residual Learning for Image Recognition",
    meta: "He et al. · CVPR 2016",
    ranks: [["CCF A", "high"]],
  },
  {
    title: "BERT: Pre-training of Deep Bidirectional Transformers",
    meta: "Devlin et al. · NAACL 2019",
    ranks: [["CCF B", "mid"]],
  },
  {
    title: "Graph Neural Networks: A Review of Methods and Applications",
    meta: "Zhou et al. · AI Open 2020",
    ranks: [
      ["SCI Q2", "mid"],
      [t("中科院 2区"), "mid"],
    ],
  },
];

function rankBadge(f: Frame, x: number, y: number, label: string, tone: Tone) {
  const { p, c } = f;
  const w = p.measure(label, 9.5, 600) + 12;
  const colors = toneColors[tone];
  p.box({ x, y: y - 8, w, h: 16 }, { fill: colors.tint, radius: 5 });
  p.text(label, x + 6, y, {
    size: 9.5,
    weight: 600,
    color: c.dark ? colors.dark : colors.light,
  });
  return w;
}

const rankInput = { x: D.x + 42, y: D.y + 166, w: D.w - 134, h: 28 };
const rankSave = { x: D.x + D.w - 80, y: D.y + 166, w: 58, h: 28 };
const settingsClose = { x: D.x + D.w - 30, y: D.y + 13, w: 20, h: 20 };

const ranksScript = script({ x: 560, y: 380 })
  .wait(400)
  .move(rankInput, 800)
  .click("focus")
  .type("key", "a1b2c3d4e5f6")
  .wait(250)
  .move(rankSave, 500)
  .click("save")
  .wait(700)
  .move(settingsClose, 600)
  .click("close")
  .wait(300)
  .mark("badges")
  .wait(2800)
  .build(1400);

const ranks = scene({
  script: ranksScript,
  draw(f) {
    const { p, c } = f;
    sidebar(f);
    card(f);
    libraryHeader(f);
    rankedPapers().forEach((paper, i) => {
      const y = main.y + 60 + i * 46;
      const r = { x: main.x + 16, y, w: main.w - 32, h: 40 };
      paperRow(f, y, "", paper.meta);
      const badges = paper.ranks.reduce(
        (sum, [label]) => sum + p.measure(label, 9.5, 600) + 16,
        0,
      );
      const titleMax = r.w - 60 - badges;
      p.text(paper.title, r.x + 38, y + 14, {
        size: 11.5,
        weight: 500,
        max: titleMax,
      });
      if (!f.after("badges")) return;
      let x =
        r.x + 38 + Math.min(p.measure(paper.title, 11.5, 500), titleMax) + 8;
      p.alpha(f.progress("badges", 250, i * 120), () => {
        for (const [label, tone] of paper.ranks)
          x += rankBadge(f, x, y + 14, label, tone) + 4;
      });
    });
    const appear = f.after("close") ? 1 - f.progress("close", 200) : 1;
    dialog(f, D, appear, () => {
      settingsFrame(f);
      tabs(f, settingsTabs, ["Agent", t("显示"), t("阅读"), t("论文库")], 3);
      p.text(t("期刊指标"), D.x + 22, D.y + 99, { size: 12, weight: 600 });
      checkbox(f, D.x + 28, D.y + 126, true);
      p.text(t("在论文库显示 easyScholar 期刊指标"), D.x + 42, D.y + 126, {
        size: 11.5,
      });
      p.text(
        t("填写 easyScholar 密钥后，可自动查询期刊分区和影响因子。"),
        D.x + 42,
        D.y + 145,
        {
          size: 10.5,
          color: c.mutedForeground,
        },
      );
      const saved = f.after("save", 200);
      input(f, rankInput, saved ? "" : f.typed("a1b2c3d4e5f6", "key"), {
        placeholder: saved
          ? t("已保存密钥；输入新密钥可替换")
          : t("输入 easyScholar 密钥"),
        focus: f.between("focus", "save"),
        secret: true,
      });
      button(f, rankSave, t("保存"));
      p.text(t("指标筛选"), D.x + 42, D.y + 222, {
        size: 10.5,
        color: c.mutedForeground,
      });
      select(
        f,
        { x: D.x + 100, y: D.y + 210, w: 170, h: 24 },
        t("只显示选中的指标"),
      );
      ["CCF", t("SCI 分区"), t("中科院分区"), t("影响因子")].forEach(
        (label, i) => {
          const x = D.x + 42 + i * 96;
          checkbox(f, x + 6, D.y + 262, true);
          p.text(label, x + 18, D.y + 262, { size: 10.5 });
        },
      );
    });
  },
});

// Hover over a highlight to read its note.
const noteText =
  "A neural network learns by adjusting its weights to reduce a cost function. Gradient descent takes small steps downhill on that cost, and backpropagation computes every partial derivative it needs in a single backward pass through the network. Without backpropagation, training deep networks would be far too slow to be practical. The same idea, applied with care, also explains why some networks learn slowly: when the gradients become very small in early layers, those layers barely change at all.";
const notesX = 44;
const notesWidth = 320;
const noteLine = (i: number) => content.y + 62 + i * 22;
const highlights = () => [
  {
    line: 1,
    tint: "rgb(250 204 21 / 34%)",
    note: t("反向传播一次反向遍历就得到全部偏导，代价与一次前向计算相当。"),
  },
  {
    line: 5,
    tint: "rgb(74 222 128 / 30%)",
    note: t("这就是梯度消失：靠近输入的层几乎学不动，第 5 章会给出原因。"),
  },
];

const hoverScript = script({ x: 520, y: 360 })
  .wait(500)
  .move({ x: notesX + 120, y: noteLine(1) }, 800)
  .mark("h0")
  .wait(1900)
  .move({ x: notesX + 160, y: noteLine(3) + 4 }, 500)
  .mark("leave")
  .wait(400)
  .move({ x: notesX + 110, y: noteLine(5) }, 500)
  .mark("h1")
  .wait(2100)
  .build(1200);

const hoverNote = scene({
  script: hoverScript,
  still: "h1",
  draw(f) {
    const { p, c } = f;
    readerTop(f, "Neural Networks and Deep Learning");
    card(f, content);
    p.text("How backpropagation works", notesX, content.y + 32, {
      size: 13,
      weight: 600,
    });
    const lines = wrap(f, noteText, notesWidth, 12);
    highlights().forEach((h, i) => {
      const text = lines[h.line];
      if (!text) return;
      const r = {
        x: notesX - 2,
        y: noteLine(h.line) - 10,
        w: p.measure(text, 12) + 4,
        h: 20,
      };
      p.box(r, { fill: h.tint, radius: 3 });
      if (!f.hover(r)) return;
      const mark = `h${i}`;
      const width = 210;
      const body = wrap(f, h.note, width - 24, 11).length * 18;
      const popover = {
        x: notesX + notesWidth + 22,
        y: r.y - 6,
        w: width,
        h: body + 38,
      };
      p.alpha(f.after(mark) ? f.progress(mark, 180, 120) : 1, () => {
        p.box(popover, {
          fill: c.popover,
          radius: 10,
          shadow: 16,
          stroke: c.border,
        });
        paragraph(f, h.note, popover.x + 12, popover.y + 18, width - 24, {
          size: 11,
          leading: 18,
        });
        glyphs.edit(
          f,
          popover.x + popover.w - 18,
          popover.y + popover.h - 15,
          c.mutedForeground,
        );
      });
    });
    lines.forEach((line, i) => p.text(line, notesX, noteLine(i), { size: 12 }));
  },
});

// Export an annotated copy of a PDF.
const contextPoint = { x: 330, y: main.y + 80 };
const contextItems = () => [
  t("复制阅读链接"),
  t("打开论文主页"),
  t("在访达中显示"),
  t("导出…"),
  t("移到图书库"),
];

const exportScript = script({ x: 520, y: 340 })
  .wait(400)
  .move(contextPoint, 800)
  .click("menu")
  .wait(500)
  .move(menuRow(contextPoint.x, contextPoint.y, 176, 3), 600)
  .wait(300)
  .click("export")
  .wait(1300)
  .mark("exported")
  .wait(400)
  .mark("preview")
  .wait(2800)
  .build(1400);

function annotatedPage(f: Frame, r: Rect) {
  const { p, c } = f;
  p.box(r, { fill: "#ffffff", radius: 3, shadow: 14 });
  const x = r.x + 14;
  const w = r.w - 28;
  const rows = [0.95, 1, 0.9, 0.97, 0.6, 1, 0.92, 0.98, 0.7, 1, 0.88, 0.5];
  rows.forEach((v, i) => {
    const y = r.y + 18 + i * 13;
    if (i === 1 || i === 2)
      p.box(
        { x: x - 2, y: y - 4, w: w * v + 4, h: 12 },
        {
          fill: "rgb(250 204 21 / 45%)",
          radius: 2,
        },
      );
    if (i === 6)
      p.box(
        { x: x - 2, y: y - 4, w: w * v + 4, h: 12 },
        {
          fill: "rgb(74 222 128 / 40%)",
          radius: 2,
        },
      );
    p.box({ x, y, w: w * v, h: 4 }, { fill: "#d4d4d8", radius: 2 });
    if (i === 9) p.line(x, y + 7, x + w * v, y + 7, "#3b82f6", 1.4);
  });
  // A note icon in the margin, as PDF readers show it.
  p.box(
    { x: r.x + r.w - 14, y: r.y + 92, w: 10, h: 10 },
    { fill: "#facc15", radius: 2 },
  );
  p.text("Scaling Laws…-原文.pdf", r.x + r.w / 2, r.y + r.h + 14, {
    size: 10,
    align: "center",
    color: c.foreground,
  });
}

/** A Downloads window showing the exported copy. */
function downloads(f: Frame, r: Rect) {
  const { p, c } = f;
  p.box(r, { fill: c.popover, radius: 10, shadow: 18, stroke: c.border });
  ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) =>
    p.circle(r.x + 13 + i * 12, r.y + 13, 3.5, color),
  );
  p.text(t("下载"), r.x + r.w / 2, r.y + 13, {
    size: 10.5,
    weight: 600,
    align: "center",
  });
  p.line(r.x, r.y + 26, r.x + r.w, r.y + 26, c.border);
  annotatedPage(f, { x: r.x + 25, y: r.y + 40, w: r.w - 50, h: 190 });
}

const exportPdf = scene({
  script: exportScript,
  draw(f) {
    const menuOpen = f.between("menu", "export");
    library(f, paperTitles.slice(0, 4), 0, menuOpen ? 0 : undefined);
    if (menuOpen)
      menu(f, contextPoint.x, contextPoint.y, 176, contextItems(), {
        appear: f.progress("menu", 150),
      });
    if (f.between("export", "exported"))
      toast(
        f,
        t("正在导出原文 PDF…"),
        f.progress("export", 200, 100),
        "loading",
      );
    if (f.after("exported"))
      toast(f, t("已保存 1 个文件"), 1 - f.progress("exported", 300, 2600));
    if (f.after("preview")) {
      const k = f.progress("preview", 400);
      f.p.alpha(k, () =>
        downloads(f, { x: 420, y: 64 + (1 - k) * 12, w: 200, h: 262 }),
      );
    }
  },
});

// Reading appearance: themes recolor the PDF, sliders scale it.
const appearanceButton = { x: 566, y: 11, w: 24, h: 22 };
const A: Rect = { x: 354, y: 40, w: 270, h: 214 };
const themeTabs = { x: A.x + 14, y: A.y + 36, w: A.w - 28, h: 26 };
const sliderX = A.x + 16;
const sliderW = A.w - 32;
const zoomY = A.y + 146;
const zoomThumb = { x: sliderX + sliderW * 0.4, y: zoomY };
const inks: Ink[] = [
  lightInk,
  { paper: "#f4ecd8", text: "#5b4636", bar: "#d9c9a8" },
  { paper: "#2f2c2f", text: "#dcd7d2", bar: "#5a555a" },
  { paper: "#000000", text: "#ffffff", bar: "#52525b" },
];
const themePane: Rect = { x: content.x, y: content.y, w: 370, h: content.h };

const appearanceScript = script({ x: 300, y: 300 })
  .wait(400)
  .move(appearanceButton, 800)
  .click("open")
  .wait(400)
  .move(tabRects(themeTabs, 5)[2], 600)
  .click("graphite")
  .wait(1600)
  .move(tabRects(themeTabs, 5)[3], 500)
  .click("black")
  .wait(1500)
  .move(zoomThumb, 600)
  .mark("grab")
  .move({ x: zoomThumb.x + 40, y: zoomY }, 900)
  .mark("drop")
  .wait(1600)
  .build(1400);

const appearance = scene({
  script: appearanceScript,
  draw(f) {
    const { p, c } = f;
    readerTop(f);
    button(f, appearanceButton, "", "ghost", {
      icon: glyphs.type,
      active: f.after("open"),
    });
    card(f, content);
    const theme = f.after("black") ? 3 : f.after("graphite") ? 2 : 0;
    const previous = theme === 3 ? 2 : 0;
    const change = theme === 3 ? "black" : "graphite";
    const zoom =
      1 +
      0.25 *
        (f.after("drop")
          ? 1
          : f.after("grab")
            ? Math.max(0, Math.min(1, (f.cursor.x - zoomThumb.x) / 40))
            : 0);
    p.ctx.save();
    p.ctx.beginPath();
    p.ctx.rect(themePane.x, themePane.y, themePane.w, themePane.h);
    p.ctx.clip();
    p.ctx.translate(themePane.x + 56, themePane.y + 14);
    p.ctx.scale(zoom, zoom);
    const sheet = { x: 0, y: 0, w: 260, h: 320 };
    if (theme) {
      pdfPage(f, sheet, inks[previous]);
      p.alpha(f.progress(change, 350), () => pdfPage(f, sheet, inks[theme]));
    } else pdfPage(f, sheet, inks[0]);
    p.ctx.restore();
    if (!f.after("open")) return;
    p.alpha(f.progress("open", 180), () => {
      p.box(A, { fill: c.popover, radius: 10, shadow: 18, stroke: c.border });
      p.text(t("阅读外观"), A.x + 16, A.y + 20, { size: 12.5, weight: 600 });
      tabs(
        f,
        themeTabs,
        [t("浅色"), t("纸张"), t("石墨"), t("纯黑"), t("跟随系统")],
        theme,
      );
      const rows: [string, string, number, number][] = [
        [t("Agent 字号"), "14", A.y + 96, 0.5],
        [
          t("原文缩放"),
          `${Math.round(zoom * 100)}%`,
          zoomY,
          0.4 + (zoom - 1) * 0.64,
        ],
        [t("译文字号"), "16", A.y + 196, 0.55],
      ];
      for (const [label, value, y, v] of rows) {
        p.text(label, sliderX, y - 16, { size: 11 });
        p.text(value, sliderX + sliderW, y - 16, {
          size: 11,
          align: "right",
          color: c.mutedForeground,
        });
        slider(f, sliderX, y, sliderW, v);
      }
    });
  },
});

// The neoread command line.
const cliPanel: Rect = { x: 22, y: 66, w: 262, h: 212 };
const installButton = {
  x: cliPanel.x + 16,
  y: cliPanel.y + 128,
  w: 140,
  h: 28,
};
const cliTerm: Rect = { x: 300, y: 46, w: 320, h: 316 };
const searchCommand = "neoread search attention dropout";
const readCommand = "neoread read 1a2b3c4d --pages 8";

const cliScript = script({ x: 200, y: 340 })
  .wait(400)
  .move(installButton, 700)
  .click("install")
  .wait(900)
  .mark("installed")
  .wait(700)
  .move({ x: 470, y: 200 }, 700)
  .click("focus")
  .wait(200)
  .type("search", searchCommand)
  .wait(300)
  .mark("results")
  .wait(1400)
  .type("read", readCommand)
  .wait(300)
  .mark("text")
  .wait(2400)
  .build(1400);

function cliLines(f: Frame) {
  const gray = "#a1a1aa";
  const lines: TerminalLine[] = [
    { text: `~ % ${f.typed(searchCommand, "search")}` },
  ];
  if (!f.after("results")) return lines;
  lines.push(
    { text: "1a2b3c4d  Attention Is All You Need  第 8 页" },
    { text: "    …we apply dropout to the output of each…", color: gray },
    { text: "共 1 条", color: gray },
    { text: `~ % ${f.typed(readCommand, "read")}` },
  );
  if (!f.after("text")) return lines;
  lines.push(
    { text: "# Attention Is All You Need" },
    { text: "## 第 8 页", color: gray },
    { text: "Residual Dropout We apply dropout to" },
    { text: "the output of each sub-layer, before…" },
    { text: "~ % " },
  );
  return lines;
}

const cli = scene({
  script: cliScript,
  draw(f) {
    const { p, c } = f;
    chrome(f);
    p.text(t("NeoRead 设置 · Agent"), cliPanel.x, 36, {
      size: 11,
      weight: 600,
      color: c.mutedForeground,
    });
    p.box(cliPanel, { fill: c.popover, radius: 12, shadow: 14 });
    p.text(t("命令行工具"), cliPanel.x + 16, cliPanel.y + 24, {
      size: 12,
      weight: 600,
    });
    paragraph(
      f,
      t(
        "在终端运行 neoread，让 Claude Code、Codex 等工具检索、阅读和导入书库中的文档。使用时 NeoRead 需要保持打开。",
      ),
      cliPanel.x + 16,
      cliPanel.y + 50,
      cliPanel.w - 32,
      { size: 10.5, leading: 17, color: c.mutedForeground },
    );
    const installed = f.after("installed");
    if (f.between("install", "installed")) {
      p.box(installButton, { fill: c.background, stroke: c.border, radius: 6 });
      p.spinner(
        installButton.x + 18,
        installButton.y + 14,
        4.5,
        f.t,
        c.mutedForeground,
      );
      p.text(
        t("安装 neoread 命令"),
        installButton.x + 30,
        installButton.y + 14,
        {
          size: 11.5,
          weight: 500,
        },
      );
    } else
      button(
        f,
        installButton,
        installed ? t("卸载 neoread 命令") : t("安装 neoread 命令"),
        "outline",
        { icon: glyphs.terminal },
      );
    p.text(
      installed
        ? t("已安装：/usr/local/bin/neoread")
        : t("将安装到 /usr/local/bin，可能需要输入密码"),
      cliPanel.x + 16,
      cliPanel.y + 178,
      { size: 10, color: c.mutedForeground, max: cliPanel.w - 32 },
    );
    terminal(f, cliTerm, cliLines(f), f.after("focus"));
  },
});

// Selection settings switches, in the same order as the real settings panel.
const interactionLabels = () => [
  t("右键弹出划词浮窗"),
  t("自动复制选中文字"),
  t("始终显示批注浮窗"),
];
const interactionY = (i: number) => D.y + 130 + i * 44;
const interactionToggle = (i: number): Rect => ({
  x: D.x + D.w - 48,
  y: interactionY(i) - 8,
  w: 26,
  h: 16,
});

function readingSettings(f: Frame, active: number) {
  dialog(f, D, 1 - f.progress("close", 240), () => {
    const { p, c } = f;
    settingsFrame(f);
    tabs(f, settingsTabs, ["Agent", t("显示"), t("阅读"), t("论文库")], 2);
    p.text(t("划词与批注"), D.x + 22, D.y + 99, { size: 12, weight: 600 });
    interactionLabels().forEach((label, i) => {
      const r = interactionToggle(i);
      const on = i === active ? f.progress("on", 220) : i === 2 ? 1 : 0;
      p.text(label, D.x + 22, interactionY(i), { size: 11.5 });
      p.box(r, { fill: c.input, radius: 8 });
      p.alpha(on, () => p.box(r, { fill: c.primary, radius: 8 }));
      p.circle(
        r.x + 8 + on * 10,
        r.y + 8,
        5.5,
        on > 0.5 ? c.primaryForeground : c.background,
      );
    });
  });
}

const reflowPairs = [
  [
    "We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.",
    "我们提出一种仅基于注意力机制的新型网络架构：Transformer。",
  ],
  [
    "Attention connects distant positions directly, without recurrence or convolutions.",
    "注意力直接连接相距较远的位置，无需循环或卷积结构。",
  ],
  [
    "Experiments show better translation quality with significantly less time to train.",
    "实验表明，模型在提升翻译质量的同时，显著缩短了训练时间。",
  ],
];
const reflow = scene({
  pointerScale: 1.5,
  script: script({ x: 470, y: 360 })
    .wait(500)
    .move(tabRects(modeTabs, 4)[2], 800)
    .click("reflow")
    .move({ x: 566, y: 330 }, 650)
    .wait(3000)
    .build(1200),
  draw(f) {
    const { p, c } = f;
    readingToolbar(f, f.after("reflow") ? 2 : 0);
    card(f, content);
    p.alpha(1 - f.progress("reflow", 350), () => {
      p.text("Attention Is All You Need", 320, 83, {
        size: 16,
        weight: 600,
        align: "center",
      });
      [54, 338].forEach((x) =>
        p.bars(
          { x, y: 124, w: 240, h: 230 },
          [1, 0.95, 1, 0.88, 1, 0.97, 0.7, 1, 0.95, 1, 0.84, 1, 0.9, 0.6],
          { gap: 16, height: 4 },
        ),
      );
    });
    p.alpha(f.progress("reflow", 350), () => {
      p.text("Abstract", 104, 78, { size: 14, weight: 600 });
      let y = 108;
      reflowPairs.forEach(([en, zh], i) => {
        p.alpha(f.progress("reflow", 350, i * 170), () => {
          const next = paragraph(f, en, 104, y, 432, {
            size: 11.5,
            leading: 18,
          });
          paragraph(f, zh, 104, next + 7, 432, {
            size: 11,
            leading: 18,
            color: c.mutedForeground,
          });
        });
        y += 88;
      });
    });
  },
});

const focusBlock = (i: number): Rect => ({
  x: 30,
  y: 97 + i * 80,
  w: 580,
  h: 68,
});
const blockFocus = scene({
  pointerScale: 1.5,
  script: script({ x: 568, y: 350 })
    .wait(500)
    .move({ x: 185, y: 278 }, 850)
    .click("third")
    .wait(1700)
    .move({ x: 190, y: 198 }, 750)
    .click("second")
    .wait(1200)
    .move({ x: 555, y: 343 }, 500)
    .mark("hint")
    .wait(2800)
    .build(1200),
  draw(f) {
    const { p, c } = f;
    readingToolbar(f, 1);
    card(f, content);
    p.line(320, 64, 320, 344, c.border);
    p.text("Abstract", 42, 77, { size: 13, weight: 600 });
    p.text(t("摘要"), 338, 77, { size: 13, weight: 600 });
    reflowPairs.forEach(([en, zh], i) => {
      const r = focusBlock(i);
      const focused =
        i === 2
          ? f.progress("third", 260) * (1 - f.progress("second", 260))
          : i === 1
            ? f.progress("second", 260)
            : 0;
      p.alpha(focused, () =>
        p.box(r, {
          fill: c.dark ? "rgb(255 255 255 / 7%)" : "rgb(0 0 0 / 5%)",
          stroke: "rgb(128 128 128 / 22%)",
          radius: 7,
        }),
      );
      paragraph(f, en, 42, r.y + 14, 258, { size: 11.5, leading: 18 });
      paragraph(f, zh, 338, r.y + 14, 258, { size: 11.5, leading: 19 });
    });
    callout(
      f,
      320,
      355,
      t("不喜欢可在「设置 → 阅读」关闭"),
      f.progress("hint", 250),
    );
  },
});

const autoCopy = scene({
  pointerScale: 1.5,
  still: "copied",
  script: script({ x: 470, y: 360 })
    .wait(500)
    .move(interactionToggle(1), 800)
    .click("on")
    .wait(600)
    .move(settingsClose, 600)
    .click("close")
    .wait(450)
    .move(selectionStart, 700)
    .mark("down")
    .move(selectionEnd, 1200)
    .mark("up")
    .wait(450)
    .mark("copied")
    .wait(1500)
    .move({ x: 465, y: 300 }, 650)
    .wait(1000)
    .build(1200),
  draw(f) {
    const { p } = f;
    readerTop(f);
    card(f, page);
    const lines = wrap(f, pageText, textWidth, 11.5);
    selection(f, lines);
    p.text("Abstract", textX, page.y + 30, { size: 13, weight: 600 });
    lines.forEach((line, i) => p.text(line, textX, lineY(i), { size: 11.5 }));
    assistantSide(f);
    sideHint(f);
    readingSettings(f, 1);
    toast(
      f,
      t("已复制"),
      f.progress("up", 200, 150) * (1 - f.progress("up", 250, 2300)),
    );
  },
});

// Table layout uses the same journal badges as the list layout.
const rankTable = scene({
  pointerScale: 1.5,
  script: script({ x: 570, y: 370 })
    .wait(450)
    .move({ x: 513, y: 38 }, 650)
    .click("table")
    .wait(500)
    .mark("badges")
    .move({ x: 266, y: 171 }, 750)
    .wait(1500)
    .move({ x: 267, y: 233 }, 650)
    .wait(2000)
    .build(1400),
  draw(f) {
    const { p, c } = f;
    sidebar(f);
    card(f);
    libraryHeader(f);
    // Explicit layout controls keep the switch gesture recognizable.
    tabs(
      f,
      { x: 473, y: 24, w: 76, h: 26 },
      [t("列表"), t("表格")],
      f.after("table") ? 1 : 0,
    );
    if (!f.after("table")) {
      rankedPapers()
        .slice(0, 4)
        .forEach((paper, i) =>
          paperRow(f, main.y + 60 + i * 62, paper.title, paper.meta),
        );
      return;
    }
    const left = main.x + 16;
    p.box(
      { x: left, y: 67, w: main.w - 32, h: 28 },
      { fill: c.muted, radius: 4 },
    );
    [
      [t("标题"), left + 8],
      [t("年份"), 468],
      [t("出处"), 516],
    ].forEach(([label, x]) =>
      p.text(String(label), Number(x), 81, {
        size: 10,
        color: c.mutedForeground,
      }),
    );
    const rows = [
      {
        title: "Attention Is All You Need",
        year: "2017",
        venue: "NeurIPS",
        ranks: [["CCF A", "high"]],
      },
      {
        title: "Highly accurate protein structure prediction",
        year: "2021",
        venue: "Nature",
        ranks: [
          ["SCI Q1", "high"],
          [t("中科院 1区"), "high"],
          ["IF 50.5", "high"],
        ],
      },
      {
        title: "BERT: Pre-training of Deep Bidirectional Transformers",
        year: "2019",
        venue: "NAACL",
        ranks: [["CCF B", "mid"]],
      },
      {
        title: "Graph Neural Networks: A Review",
        year: "2020",
        venue: "AI Open",
        ranks: [
          ["SCI Q2", "mid"],
          [t("中科院 2区"), "mid"],
        ],
      },
    ] as const;
    rows.forEach((row, i) => {
      const y = 114 + i * 62;
      p.text(row.title, left + 8, y, { size: 10.5, weight: 500, max: 274 });
      p.text(row.year, 468, y, { size: 10, color: c.mutedForeground });
      p.text(row.venue, 516, y, {
        size: 10,
        color: c.mutedForeground,
        max: 88,
      });
      p.alpha(f.progress("badges", 350, i * 140), () => {
        let x = left + 8;
        for (const [label, tone] of row.ranks)
          x += rankBadge(f, x, y + 23, label, tone) + 5;
      });
      p.line(left, y + 43, 616, y + 43, c.border);
    });
  },
});

const builders = {
  reflow: () => reflow,
  blockFocus: () => blockFocus,
  autoCopy: () => autoCopy,
  rankTable: () => rankTable,
  detect: () => detect,
  login: () => login,
  api: () => apiScene,
  models: () => models,
  link: () => link,
  pdf: () => pdf,
  modes: () => modes,
  assistant,
  quote,
  research,
  pages,
  overview: () => overview,
  zotero: () => zotero,
  connector,
  ranks: () => ranks,
  hoverNote: () => hoverNote,
  exportPdf: () => exportPdf,
  appearance: () => appearance,
  cli: () => cli,
} satisfies Record<string, () => Scene>;
export type SceneId = keyof typeof builders;

// Scripts that type or stream text last as long as that text, so they are
// built once per language.
const built = new Map<string, Scene>();
export function sceneFor(id: SceneId): Scene {
  const key = `${currentLanguage()}:${id}`;
  let scene = built.get(key);
  if (!scene) {
    scene = builders[id]();
    built.set(key, scene);
  }
  return scene;
}
