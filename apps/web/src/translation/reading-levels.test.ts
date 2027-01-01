import { describe, expect, it } from "vitest";
import type { ReadingLevel } from "@neoread/api";
import type { PDFBlock } from "@neoread/core";
import example from "../../../server/internal/neoread/example-paper/analysis/manifest.json";
import {
  levelBatches,
  levelParagraphs,
  localExtract,
  paperSentences,
  paperExtras,
  paragraphInsight,
  quoteTranslation,
} from "./reading-levels";

it("keeps original sentences including spaces, decimal scores, references and inline math", () => {
  const source =
    "  See Fig. 2 for details. We achieve 28 . 4 BLEU. Observe $x. Y$ here. 这是第一句。第二句！";
  const parts = paperSentences(source);
  expect(parts.join("")).toBe(source);
  expect(parts.map((s) => s.trim())).toEqual([
    "See Fig. 2 for details.",
    "We achieve 28 . 4 BLEU.",
    "Observe $x. Y$ here.",
    "这是第一句。",
    "第二句！",
  ]);
  expect(paperSentences(" \n")).toEqual([]);
});
it("extracts a quantitative finding locally with no rewrites", () => {
  const sentences = paperSentences(
    "We use a baseline. The Transformer achieves 28.4 BLEU. Training takes three days. Earlier methods use recurrence.",
  );
  const result = localExtract(sentences);
  expect(result.takeaway).toBe("The Transformer achieves 28.4 BLEU.");
  expect(result.evidence).toContain(result.takeaway);
  expect(
    result.evidence.every((q) => sentences.some((s) => s.trim() === q)),
  ).toBe(true);
  expect(
    localExtract(paperSentences("实验结果表明，准确率提高了三个百分点。"))
      .topic,
  ).toContain("实验");
});
it("retains the sample paper's BLEU finding and filters function words from topics", () => {
  const paragraphs = levelParagraphs(example.blocks);
  const finding = localExtract(paragraphs.get("p8-b6")!.sentences);
  expect(finding.takeaway).toContain("BLEU score of 28 . 4");
  expect(finding.topic).toContain("BLEU");
  for (const { blockId, sentences } of paragraphs.values()) {
    expect(sentences.join("")).toBe(
      example.blocks.find((b) => b.id === blockId)?.text,
    );
    expect(localExtract(sentences).topic.split(" · ")).not.toContainEqual(
      expect.stringMatching(/^(on|to|of|in|is|we|the|each)$/i),
    );
  }
});
it("only pairs a quote with an exact extracted translation anchor", () => {
  const translation = {
    status: "complete" as const,
    blockId: "one",
    sourceHash: "hash",
    sentences: [
      { source: "28.4 BLEU.", anchor: "28 . 4 BLEU.", target: "28.4 分。" },
      { source: "A second sentence.", target: "第二句。" },
    ],
  };
  expect(quoteTranslation("28 . 4 BLEU.", translation)).toBe("28.4 分。");
  expect(quoteTranslation("28.4 BLEU. A second sentence.", translation)).toBe(
    "28.4 分。第二句。",
  );
  expect(quoteTranslation("4 BLEU.", translation)).toBeUndefined();
  expect(
    quoteTranslation("28.4 BLEU.", { ...translation, status: "failed" }),
  ).toBe("28.4 分。");
  expect(
    quoteTranslation("28.4 BLEU.", { ...translation, status: "running" }),
  ).toBeUndefined();
});
it("batches inside sections, skips assets and resumes only matching sources", () => {
  const block = (
    id: string,
    label = "text",
    text = "Some text.",
  ): PDFBlock => ({
    id,
    label,
    text,
    page: 1,
    bounds: { x: 0.2, y: 0.2, height: 0.25, width: 0.4 },
  });
  const blocks = [
    block("title", "doc_title"),
    block("byline", "text", "Name test@example.org"),
    block("a", "abstract"),
    block("one"),
    block("fig", "image"),
    block("eq", "display_formula"),
    block("h", "paragraph_title"),
    block("b"),
    block("c"),
    block("ref", "reference_content"),
  ];
  const paragraphs = levelParagraphs(blocks);
  const saved = new Map([
    ["one", { source: "Some text." } as ReadingLevel],
    ["b", { source: "stale text" } as ReadingLevel],
  ]);
  expect(
    levelBatches(blocks, paragraphs, saved).map((batch) =>
      batch.map((p) => p.blockId),
    ),
  ).toEqual([["a"], ["b", "c"]]);
  const long = Array.from({ length: 18 }, (_, i) => block(String(i)));
  expect(
    levelBatches(long, levelParagraphs(long), new Map()).map((b) => b.length),
  ).toEqual([8, 8, 2]);
});

it.each([
  ["We propose a new method for video classification.", "method"],
  ["Experiments show that our model achieves 28.4 BLEU.", "result"],
  ["The main limitation is the memory cost.", "limitation"],
  ["How can we reduce memory consumption?", "question"],
  ["Previous work studied attention mechanisms.", "background"],
  ["本研究提出一种新的编码方法。", "method"],
  ["实验表明，准确率提高了三个点。", "result"],
  ["该方法仍然无法处理长序列。", "limitation"],
  ["We use a batch size of 64.", "method"],
])(
  "recognizes the rhetorical role of %s without calling the model",
  (text, role) => {
    expect(localExtract([text]).role).toBe(role);
  },
);

it("keeps a second piece of context for short paragraphs and ranks complete terms", () => {
  const example = localExtract([
    "Previous work used recurrent networks.",
    "We propose multi-head attention.",
  ]);
  expect(example.takeaway).toBe("We propose multi-head attention.");
  expect(example.evidence).toHaveLength(2);
  expect(example.topic).toMatch(/multi-head attention/i);
  expect(
    localExtract(["本文提出多头注意力机制，用于序列建模。"]).topic,
  ).toContain("多头注意力");
});

it("keeps decimal metric thresholds in the paper and groups actual emails", () => {
  const rows = [
    "We report mAP@0.5 and IoU@0.75.",
    "precision@0.50:0.95 improved.",
    "Contact first.last@lab2.example.edu",
  ].map((text, i): PDFBlock => ({
    id: String(i),
    page: 1,
    label: "text",
    text,
    bounds: { x: 0, y: 0, width: 1, height: 0.1 },
  }));
  expect([...paperExtras(rows).keys()]).toEqual(["2"]);
  expect([...levelParagraphs(rows).keys()]).toEqual(["0", "1"]);
});

it("groups contiguous footnotes and author credits separately", () => {
  const extras = paperExtras(example.blocks);
  expect(extras.get("p1-b10")).toEqual({ first: "p1-b4", kind: "authors" });
  expect(extras.get("p1-b15")).toEqual({ first: "p1-b13", kind: "footnotes" });
  expect(extras.has("p1-b12")).toBe(false);
  expect(localExtract(["编码器：编码器由六层堆叠而成。"]).topic).toBe("编码器");
});

it("uses the paragraph's definition instead of isolated words in the selected sentence", () => {
  const topics = [
    ["编码器：编码器由六层堆叠而成。每一层包含两个子层。", "编码器"],
    ["模型采用编码器—解码器结构。第二句解释计算细节。", "编码器—解码器"],
    [
      "注意力函数可以描述为：将一个查询映射为输出。输出通过加权求和计算得到。",
      "注意力函数",
    ],
    ["我们将这种方法称为“自适应采样”。", "自适应采样"],
    [
      "本文认为，Transformer 是首个不使用与序列对齐的 RNN 的模型。",
      "Transformer",
    ],
    ["我们使用一种新的采样策略。这一策略的效果将在下一节讨论。", "采样策略"],
  ];
  for (const [text, topic] of topics)
    expect(localExtract(paperSentences(text)).topic).toBe(topic);
});

it("keeps first-page credits out of local and AI topics without dropping body text", () => {
  const block = (id: string, label: string, text: string) => ({
    ...example.blocks[2],
    id,
    page: 1,
    label,
    text,
  });
  const paper = [
    block("t", "doc_title", "An experiment"),
    block("a", "text", "Kaiming He"),
    block("b", "text", "Microsoft Research"),
    block("c", "text", "{name, id} @example.edu"),
    block("abstract", "abstract", "A short abstract."),
    block("doi", "text", "DOI: 10.1234/xyz.123"),
    block("h", "paragraph_title", "I. Introduction"),
    block("p", "text", "We achieve an mAP@.5 of 55.7%."),
  ];
  const extras = paperExtras(paper);
  expect([...levelParagraphs(paper, extras).keys()]).toEqual(["abstract", "p"]);
  expect(extras.get("doi")).toEqual({ first: "doi", kind: "publication" });
  expect(extras.get("b")).toEqual({ first: "a", kind: "authors" });
  expect(levelParagraphs([paper[0], paper[7], paper[6]]).has("p")).toBe(true);
});

it("recognizes a numbered author list after references and keeps the appendix", () => {
  const row = (id: string, text: string, label = "text") => ({
    ...example.blocks[2],
    id,
    label,
    text,
  });
  const paper = [
    row("ref", "[1] A cited paper", "reference_content"),
    row("note", "Data are available on request."),
    row("names", "A. B. Smith, 1 C. Jones, 2 D. Yang, 1,3 E. Chan, 4"),
    row("affiliation", "1 University of Science"),
    row("header", "Journal", "header"),
    row("foot", "a Deceased, April 2012."),
    row("appendix", "Appendix A", "paragraph_title"),
    row("result", "The full sample confirms the finding."),
  ];
  expect([...levelParagraphs(paper).keys()]).toEqual(["note", "result"]);
  expect(paperExtras(paper).get("affiliation")).toEqual({
    first: "names",
    kind: "authors",
  });
});

it("retains a terminal citation number and reads quotes saved before the boundary fix", () => {
  const text = "We test a model. It has 175 billion parameters. 2";
  expect(paperSentences(text)).toEqual([
    "We test a model. ",
    "It has 175 billion parameters. 2",
  ]);
  expect(paperSentences("A sentence. 2. Another item.").join("")).toBe(
    "A sentence. 2. Another item.",
  );
  const translation = {
    blockId: "p",
    status: "complete" as const,
    sourceHash: "s",
    sentences: [
      { source: "We test a model.", target: "测试模型。" },
      {
        source: "It has 175 billion parameters. 2",
        target: "它有 1750 亿参数。",
      },
    ],
  };
  expect(
    paragraphInsight(paperSentences(text), translation, {
      source: text,
      topic: "模型",
      takeaway: "要点",
      evidence: ["It has 175 billion parameters."],
    } as ReadingLevel).excerpts,
  ).toEqual(["它有 1750 亿参数。"]);
  expect(quoteTranslation("parameters.", translation)).toBeUndefined();
});

it.each([
  ["We use the metric [ ? ] is defined here.", "We use the metric [ ?"],
  ["The distance is invariant [ ? ].", "The distance is invariant [ ?"],
  ["A matrix (resp. B) and C (resp. D) align.", "D) align."],
])("restores only verified old sentence boundaries in %s", (text, quote) => {
  const tr = {
    blockId: "p",
    status: "complete" as const,
    sourceHash: "s",
    sentences: [{ source: text, target: "完整译句。" }],
  };
  const saved = { source: text, evidence: [quote] } as ReadingLevel;
  const sentences = paperSentences(text);
  expect(sentences).toEqual([text]);
  expect(paragraphInsight(sentences, tr, saved).excerpts).toEqual([
    "完整译句。",
  ]);
  expect(
    paragraphInsight(sentences, tr, {
      ...saved,
      evidence: [quote.slice(1)],
    }).excerpts,
  ).toEqual([]);
  expect(paragraphInsight([text, text], tr, saved).excerpts).toEqual([]);
});

it("reselects local excerpts on verified translation boundaries only", () => {
  const sentences = ["We propose a scheme. ", "The cost is low. "];
  const tr = {
    blockId: "p",
    status: "complete" as const,
    sourceHash: "s",
    sentences: [{ source: sentences.join(""), target: "提出低成本方案。" }],
  };
  expect(paragraphInsight(sentences, tr).point).toBe("提出低成本方案。");
  expect(paragraphInsight([...sentences, "Different."], tr).point).toBe("");
});

describe("paper bylines", () => {
  const row = (id: string, text: string, label = "text", page = 1) => ({
    ...example.blocks[2],
    id,
    label,
    page,
    text,
  });
  const title = row("title", "A study", "doc_title");
  const author = row("author", "A. Chen, Lab a@lab.example.edu");
  const heading = row("heading", "Introduction", "paragraph_title");
  const abstract = row("abstract", "Abstract text.", "abstract");

  it.each([
    ["no title", [author, heading], ["author"], []],
    [
      "joined names",
      [
        title,
        row("names", "Alice Chen and Bob Jones alice@lab.example.edu"),
        heading,
      ],
      ["names"],
      [],
    ],
    [
      "Chinese name",
      [title, row("name", "陈明 ming@lab.example.edu"), heading],
      ["name"],
      [],
    ],
    [
      "uppercase prose",
      [
        title,
        author,
        row("body", "SEND RESULTS TO study@example.org"),
        heading,
      ],
      ["author"],
      ["body"],
    ],
    [
      "title case prose",
      [title, author, row("body", "Please Email study@example.org"), heading],
      ["author"],
      ["body"],
    ],
    [
      "unspaced prose",
      [row("body", "请将研究结果发送至study@example.org")],
      [],
      ["body"],
    ],
    [
      "prose before abstract",
      [
        title,
        row(
          "body",
          "This study investigates the effect of temperature on growth.",
        ),
        abstract,
      ],
      [],
      ["body", "abstract"],
    ],
    ["send request", [row("body", "请发送至 study@example.org")], [], ["body"]],
    [
      "contact request",
      [row("body", "请联系 study@example.org")],
      [],
      ["body"],
    ],
    [
      "request after author",
      [title, author, row("body", "请发送至 study@example.org"), heading],
      ["author"],
      ["body"],
    ],
    [
      "Chinese name before abstract",
      [title, row("name", "陈明"), abstract],
      ["name"],
      ["abstract"],
    ],
    [
      "affiliation superscripts",
      [title, row("names", "Alice Chen¹, Bob Jones²"), abstract],
      ["names"],
      ["abstract"],
    ],
    [
      "shared mailbox",
      [title, row("name", "Alice Chen lab@lab.example.edu"), heading],
      ["name"],
      [],
    ],
    [
      "delivery instruction",
      [title, row("body", "发送至 study@example.org"), heading],
      [],
      ["body"],
    ],
    [
      "submission instruction",
      [title, row("body", "投稿请发 study@example.org"), heading],
      [],
      ["body"],
    ],
    [
      "affiliation with a connector",
      [
        title,
        row("name", "Alice Chen"),
        row("lab", "Institute for Advanced Study"),
        abstract,
      ],
      ["name", "lab"],
      ["abstract"],
    ],
    [
      "plain affiliation numbers",
      [title, row("names", "Alice Chen1, Bob Jones2"), abstract],
      ["names"],
      ["abstract"],
    ],
  ] as const)(
    "distinguishes credits from body text: %s",
    (_, rows, authors, body) => {
      const paper = [...rows];
      expect.soft([...paperExtras(paper).keys()]).toEqual(authors);
      const paragraphs = levelParagraphs(paper);
      expect.soft([...paragraphs.keys()]).toEqual(body);
      for (const id of body)
        expect
          .soft(paragraphs.get(id)?.sentences.join(""))
          .toBe(paper.find((block) => block.id === id)!.text);
    },
  );

  it.each(["陈明", "顾明", "欧阳明", "钱明", "陈发"])(
    "uses the position of a Chinese name with a mailbox: %s",
    (name) => {
      const line = row("name", `${name} ming@lab.example.edu`);
      const opening = [title, line, heading];
      expect(paperExtras(opening).get("name")?.kind).toBe("authors");
      expect(levelParagraphs(opening).has("name")).toBe(false);

      const body = [title, heading, line];
      expect(paperExtras(body).has("name")).toBe(false);
      expect(levelParagraphs(body).has("name")).toBe(true);
    },
  );

  it.each([
    "寄给 study@example.org",
    "研究数据 study@example.org",
    "Results for Model Selection",
    "Model F1",
    "Model1, Model2",
  ])("keeps ambiguous text before an abstract: %s", (text) => {
    const paper = [title, row("body", text), abstract];
    expect(paperExtras(paper).size).toBe(0);
    expect([...levelParagraphs(paper).keys()]).toEqual(["body", "abstract"]);
  });

  it("confines untitled credits to the opening run on page one", () => {
    const body = row("body", "We collected samples.");
    const later = row("later", author.text);
    const second = row("second", "Contact a@lab.example.edu", "text", 2);
    for (const paper of [[body, later], [heading, later], [second]]) {
      expect(paperExtras(paper).size).toBe(0);
      expect([...levelParagraphs(paper).keys()]).toEqual(
        paper.filter((b) => b.label === "text").map((b) => b.id),
      );
    }
  });

  it("keeps a name and affiliation together before the abstract without email", () => {
    const paper = [
      title,
      row("name", "Alice Chen"),
      row("lab", "University of Science"),
      abstract,
    ];
    expect([...paperExtras(paper).keys()]).toEqual(["name", "lab"]);
    expect([...levelParagraphs(paper).keys()]).toEqual(["abstract"]);
  });

  it("keeps ordinary names and stops before prose even with a later abstract", () => {
    const name = row("name", "Alice Chen alice@lab.example.edu");
    const body = row("body", "We contacted study@example.org");
    const paper = [title, name, body, abstract];
    expect([...paperExtras(paper).keys()]).toEqual(["name"]);
    expect([...levelParagraphs(paper).keys()]).toEqual(["body", "abstract"]);
  });

  it("leaves long near-matches in the body", () => {
    const body = row(
      "body",
      "Of ".repeat(3000) + "Results to study@example.org",
    );
    const paper = [title, body, heading];
    expect(paperExtras(paper).size).toBe(0);
    expect([...levelParagraphs(paper).keys()]).toEqual(["body"]);
  });
});

it("uses email as a byline clue without hiding paragraphs that mention an address", () => {
  const row = (id: string, text: string, label = "text", page = 1) => ({
    ...example.blocks[2],
    id,
    label,
    page,
    text,
  });
  const title = row("title", "A study", "doc_title");
  const author = row("author", "A. Chen, Lab a@lab.example.edu");
  const heading = row("heading", "Introduction", "paragraph_title");
  const body = row(
    "body",
    "We sent the test results to study@example.org for review.",
  );
  const later = row(
    "later",
    "Contact data@example.org to obtain the dataset.",
    "text",
    2,
  );
  const paper = [title, author, heading, body, later];
  expect([...paperExtras(paper).keys()]).toEqual(["author"]);
  expect([...levelParagraphs(paper).keys()]).toEqual(["body", "later"]);
  expect([...levelParagraphs([title, body, heading]).keys()]).toEqual(["body"]);
  expect([...levelParagraphs([title, author, body]).keys()]).toEqual(["body"]);
  expect([...levelParagraphs([body, later]).keys()]).toEqual(["body", "later"]);
});

it.each([
  [true, ""],
  [false, ""],
  [true, "."],
  [false, "."],
] as const)(
  "keeps body emails outside the byline (heading=%s, punctuation='%s')",
  (heading, punctuation) => {
    const row = (id: string, text: string, label = "text") => ({
      ...example.blocks[2],
      id,
      label,
      text,
    });
    const title = row("title", "A study", "doc_title");
    const author = row("author", "A. Chen, Lab a@lab.example.edu");
    const findings = row("findings", "These findings are important.");
    const results = row(
      "results",
      "We collected 500 samples. Participants sent all results to study@example.org" +
        punctuation,
    );
    const end = heading
      ? [row("intro", "Introduction", "paragraph_title")]
      : [];
    const paper = [title, author, findings, results, ...end];
    expect
      .soft([...paperExtras(paper)])
      .toEqual([["author", { first: "author", kind: "authors" }]]);
    expect
      .soft([...levelParagraphs(paper).keys()])
      .toEqual(["findings", "results"]);

    const body = [
      title,
      row(
        "p",
        "Participants sent all results to study@example.org" + punctuation,
      ),
      ...end,
    ];
    expect.soft(paperExtras(body).size).toBe(0);
    expect.soft([...levelParagraphs(body).keys()]).toEqual(["p"]);
  },
);

it.each([
  "In June we collected 500 samples. Participants sent all results to study@example.org",
  "The United States study asked participants to send their responses to study@example.org",
])(
  "retains prose starting with capitalized words after a byline: %s",
  (text) => {
    const row = (id: string, text: string, label = "text") => ({
      ...example.blocks[2],
      id,
      label,
      text,
    });
    const title = row("title", "A study", "doc_title");
    const author = row("author", "A. Chen, Lab a@lab.example.edu");
    const body = row("body", text);
    const intro = row("intro", "Introduction", "paragraph_title");
    for (const paper of [
      [title, author, body, intro],
      [title, author, body],
    ]) {
      expect
        .soft([...paperExtras(paper)])
        .toEqual([["author", { first: "author", kind: "authors" }]]);
      expect.soft([...levelParagraphs(paper).keys()]).toEqual(["body"]);
    }
  },
);

it("recognizes complete name, affiliation and contact lines without an abstract", () => {
  const paper = [
    "A study",
    "Alice Chen",
    "University of Science",
    "Contact alice@lab.example.edu",
    "B. Jones, Research Lab bob@lab.example.edu",
  ].map((text, i) => ({
    ...example.blocks[2],
    id: String(i),
    label: i ? "text" : "doc_title",
    text,
  }));
  expect([...paperExtras(paper).keys()]).toEqual(["1", "2", "3", "4"]);
  expect(levelParagraphs(paper).size).toBe(0);
});
