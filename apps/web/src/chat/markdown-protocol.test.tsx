// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { MessageMarkdown } from "./MessageMarkdown";
import { ChatCitationNavigation } from "./citations";

vi.mock("./MathFormula", () => ({
  default: ({ value, display }: { value: string; display: boolean }) => (
    <span data-math={display ? "display" : "inline"}>{value}</span>
  ),
}));
vi.mock("./CodeBlock", () => ({
  default: ({ content }: { content: string }) => <pre>{content}</pre>,
}));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = (content: string, generating = false) =>
  act(async () =>
    root.render(
      <MessageMarkdown
        content={content}
        generating={generating}
        animated={false}
      />,
    ),
  );

it("recognizes Codex math without interpreting code, literal brackets or escaped delimiters", async () => {
  await render(
    String.raw`行内 \(T_i\)，独立 \[\operatorname{VG}(a)>\operatorname{VG}(c_{\mathrm{canonical}})\]，美元 $x$。

\[
\begin{matrix}a & b \\ c & d\end{matrix}
\]

普通 [a+b]，转义 \\(not math\\)。` +
      "\n`\\(code\\)`\n\n```text\n\\[code\\]\n```",
  );
  expect(
    [...host.querySelectorAll("[data-math]")].map((e) => [
      e.getAttribute("data-math"),
      e.textContent,
    ]),
  ).toEqual([
    ["inline", "T_i"],
    [
      "display",
      String.raw`\operatorname{VG}(a)>\operatorname{VG}(c_{\mathrm{canonical}})`,
    ],
    ["inline", "x"],
    ["display", String.raw`\begin{matrix}a & b \\ c & d\end{matrix}`],
  ]);
  expect(host.textContent).toContain("普通 [a+b]");
  expect(host.querySelector("code")?.textContent).toBe(String.raw`\(code\)`);
  expect(host.querySelector("pre")?.textContent).toContain(
    String.raw`\[code\]`,
  );
});

it("renders completed delimiters after arbitrary streaming cuts, including long answers", async () => {
  const text = String.raw`公式 \[a_1 + \frac{b}{c}\] 和 \(x\)`;
  for (let i = 1; i <= text.length; i++) await render(text.slice(0, i), true);
  expect(host.querySelectorAll("[data-math]")).toHaveLength(2);
  await render("前文。".repeat(12000) + "\n\n" + text);
  expect(host.querySelectorAll("[data-math]")).toHaveLength(2);
});

it("uses the same formula and citation rules in the animated streaming renderer", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  await act(async () =>
    root.render(
      <MessageMarkdown content={String.raw`\(x_1\) citeS64`} generating />,
    ),
  );
  expect(host.querySelector('[data-animated="true"]')).not.toBeNull();
  expect(host.querySelector('[data-math="inline"]')?.textContent).toBe("x_1");
  expect(host.textContent).toContain("[S64]");
});

it.each(["x\n- y", "x\n> y", "x\n\n+ y", "x\n# y"])(
  "protects display math from Markdown block syntax: %s",
  async (value) => {
    await render("\\[\n" + value + "\n\\]\n\n正常段落");
    expect(host.querySelector('[data-math="display"]')?.textContent).toBe(
      value,
    );
    expect(host.querySelector("ul,blockquote,h1")).toBeNull();
    expect(host.textContent).toContain("正常段落");
  },
);

it.each(["", "ci", "cite", "filecite", "cite", "citeS999citeS64"])(
  "does not expose damaged citation markers: %s",
  async (marker) => {
    await render("结论 " + marker, true);
    expect(host.textContent).not.toContain("");
    expect(host.querySelector("button.chat-source-jump")).toBeNull();
  },
);

it("shows readable citation labels in a stream and only links saved known sources", async () => {
  const content = "结论 citeS64S65，另见 [S64]。`citeS64`";
  for (const part of ["结论 citeS", "结论 citeS64", content])
    await render(part, true);
  expect(host.querySelectorAll("button.chat-source-jump")).toHaveLength(0);
  expect(host.textContent).toContain("结论 [S64][S65]");
  const navigate = vi.fn();
  await act(async () =>
    root.render(
      <ChatCitationNavigation.Provider value={{ sourceIds: ["S64"], navigate }}>
        <MessageMarkdown
          content={content + " [伪造](#neoread-evidence?source=S999)"}
        />
      </ChatCitationNavigation.Provider>,
    ),
  );
  const links = host.querySelectorAll<HTMLButtonElement>(
    "button.chat-source-jump",
  );
  expect(links).toHaveLength(2);
  expect(links[0].textContent).toBe("");
  expect(links[0].getAttribute("aria-label")).toBe("跳转到原文段落 S64");
  expect(links[0].querySelector("svg")).not.toBeNull();
  links[0].click();
  expect(navigate).toHaveBeenCalledExactlyOnceWith("S64");
  expect(host.querySelector("code")?.textContent).toBe("citeS64");
});

it.each(["【S64】", "［S64］", "（S64、S65）", "(S64, S65)", "[S64; S65]"])(
  "links only validated IDs in multilingual source labels: %s",
  async (label) => {
    const navigate = vi.fn();
    await act(async () =>
      root.render(
        <ChatCitationNavigation.Provider
          value={{ sourceIds: ["S64"], navigate }}
        >
          <MessageMarkdown
            content={`依据原文 ${label}，代码保留原样：\`${label}\``}
          />
        </ChatCitationNavigation.Provider>,
      ),
    );
    const links = host.querySelectorAll<HTMLButtonElement>(
      "button.chat-source-jump",
    );
    expect(links).toHaveLength(1);
    links[0].click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("S64");
    expect(host.querySelector("code")?.textContent).toBe(label);
  },
);

it.each([
  "[S84][S109]",
  "[S84] [S109]",
  "[S84, S109]",
  "【S84、S109】",
  "citeS84S109",
  "[S84][S109][S84]",
])("groups adjacent references into one icon: %s", async (references) => {
  await act(async () =>
    root.render(
      <ChatCitationNavigation.Provider
        value={{ sourceIds: ["S84", "S109"], navigate: vi.fn() }}
      >
        <MessageMarkdown content={`依据原文${references}。`} />
      </ChatCitationNavigation.Provider>,
    ),
  );
  const buttons = host.querySelectorAll<HTMLButtonElement>(
    "button.chat-source-jump",
  );
  expect(buttons).toHaveLength(1);
  expect(host.textContent).toBe("依据原文。");
  expect(buttons[0].getAttribute("aria-label")).toBe("查看 2 处原文引用");
});

it.each(["[S84]另一句话[S109]", "[S84]\n\n[S109]", "[S84][S999][S109]"])(
  "keeps references separated by text, paragraphs or unknown sources distinct: %s",
  async (content) => {
    await act(async () =>
      root.render(
        <ChatCitationNavigation.Provider
          value={{ sourceIds: ["S84", "S109"], navigate: vi.fn() }}
        >
          <MessageMarkdown content={content} />
        </ChatCitationNavigation.Provider>,
      ),
    );
    expect(host.querySelectorAll("button.chat-source-jump")).toHaveLength(2);
    if (content.includes("S999")) expect(host.textContent).toContain("[S999]");
  },
);

it("links direct blockId citations only once their search evidence is saved", async () => {
  const content =
    "结论 citec41151675761-182 和 [0a1b2c3d4e5f-7]，未知 citec41151675761-999 与 [c41151675761-998]，散文 (well-known) [2020-2021]。";
  await render(content, true);
  expect(host.querySelectorAll("button.chat-source-jump")).toHaveLength(0);
  expect(host.textContent).toContain(
    "结论 [c41151675761-182] 和 [0a1b2c3d4e5f-7]",
  );
  const navigate = vi.fn();
  await act(async () =>
    root.render(
      <ChatCitationNavigation.Provider
        value={{
          sourceIds: ["c41151675761-182", "0a1b2c3d4e5f-7"],
          navigate,
        }}
      >
        <MessageMarkdown content={content} />
      </ChatCitationNavigation.Provider>,
    ),
  );
  const links = host.querySelectorAll<HTMLButtonElement>(
    "button.chat-source-jump",
  );
  expect([...links].map((link) => link.getAttribute("aria-label"))).toEqual([
    "跳转到原文段落 c41151675761-182",
    "跳转到原文段落 0a1b2c3d4e5f-7",
  ]);
  links[1].click();
  expect(navigate).toHaveBeenCalledExactlyOnceWith("0a1b2c3d4e5f-7");
  expect(host.textContent).toContain(
    "未知 [c41151675761-999] 与 [c41151675761-998]，散文 (well-known) [2020-2021]。",
  );
});

it.each([
  "[S10 对应的摘要原文，blockId 5085806ae514-10]",
  "[摘要原文，blockId: 5085806ae514-10]",
  "[blockId=5085806ae514-10]",
])(
  "renders an explanatory blockId citation as one validated arrow: %s",
  async (marker) => {
    const block = "5085806ae514-10";
    const navigate = vi.fn();
    await act(async () =>
      root.render(
        <ChatCitationNavigation.Provider
          value={{ sourceIds: [block], navigate }}
        >
          <MessageMarkdown
            content={`方法学问题 ${marker}。代码：\`${marker}\``}
          />
        </ChatCitationNavigation.Provider>,
      ),
    );
    const links = host.querySelectorAll<HTMLButtonElement>(
      "button.chat-source-jump",
    );
    expect(links).toHaveLength(1);
    expect(host.textContent).toBe(`方法学问题 。代码：${marker}`);
    links[0].click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(block);
    expect(host.querySelector("code")?.textContent).toBe(marker);
  },
);

it.each([
  "[S10 对应的摘要原文，blockId 5085806ae514-999]",
  "[S10 blockId 5085806ae514-10，blockId 5085806ae514-11]",
  "[S10 对应的摘要原文]",
  "[S10 blockId 5085806ae514-10",
])(
  "preserves an unresolved or ambiguous explanatory citation: %s",
  async (marker) => {
    await act(async () =>
      root.render(
        <ChatCitationNavigation.Provider
          value={{
            sourceIds: ["S10", "5085806ae514-10", "5085806ae514-11"],
            navigate: vi.fn(),
          }}
        >
          <MessageMarkdown content={marker} />
        </ChatCitationNavigation.Provider>,
      ),
    );
    expect(host.querySelectorAll("button.chat-source-jump")).toHaveLength(0);
    expect(host.textContent).toBe(marker);
  },
);

it("renders tagged equations as display math whatever delimiters the model used", async () => {
  await render(
    [
      "$$\nE=mc^2 \\tag{1}\n$$",
      "$$F=ma \\tag{2}$$",
      "\\[a=b \\tag{3}\\]",
      "行内 $x \\tag{4}$、\\(y \\tag{5}\\) 与 $$z$$ 保持在段落里，常规 $w$。",
      "**加粗**仍是 Markdown。",
    ].join("\n\n"),
  );
  expect(
    [...host.querySelectorAll("[data-math]")].map((e) => [
      e.getAttribute("data-math"),
      e.textContent,
    ]),
  ).toEqual([
    ["display", String.raw`E=mc^2 \tag{1}`],
    ["display", String.raw`F=ma \tag{2}`],
    ["display", String.raw`a=b \tag{3}`],
    ["inline", String.raw`x \tag{4}`],
    ["inline", String.raw`y \tag{5}`],
    ["inline", "z"],
    ["inline", "w"],
  ]);
  expect(host.querySelectorAll(".markdown-pre [data-math]")).toHaveLength(3);
  expect(host.querySelector("p [data-math]")?.textContent).toBe(
    String.raw`x \tag{4}`,
  );
  expect(host.querySelector("strong")?.textContent).toBe("加粗");
});
