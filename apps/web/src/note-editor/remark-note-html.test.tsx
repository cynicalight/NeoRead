// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { afterEach, expect, it, vi } from "vitest";
import { MessageMarkdown } from "../chat/MessageMarkdown";
import { markdownPrintHTML } from "../markdown-pdf";
import { remarkNoteHtml } from "./remark-note-html";
import { openNoteLink } from "./note-links";

vi.mock("./note-links", () => ({ openNoteLink: vi.fn() }));

const html = (markdown: string) =>
  renderToStaticMarkup(
    <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkNoteHtml]}>
      {markdown}
    </ReactMarkdown>,
  );

it("renders whitelisted color tags and == highlights from validated values", () => {
  expect(
    html(
      '<span style="color:#E8746B">红</span> <mark style="background-color:#123456">自定</mark> ==黄== <mark>默</mark>',
    ),
  ).toBe(
    '<p><span class="note-color" data-note-color="red">红</span> ' +
      '<mark class="note-highlight" style="background-color:#123456">自定</mark> ' +
      '<mark class="note-highlight" data-note-color="yellow">黄</mark> ' +
      '<mark class="note-highlight" data-note-color="yellow">默</mark></p>',
  );
  expect(html("<u>下</u><sup>2</sup><sub>i</sub>第一行<br />第二行")).toBe(
    "<p><u>下</u><sup>2</sup><sub>i</sub>第一行<br/>\n第二行</p>",
  );
  expect(html("==**粗**体==")).toBe(
    '<p><mark class="note-highlight" data-note-color="yellow"><strong>粗</strong>体</mark></p>',
  );
});

it.each([
  ['<span style="color:red;background:url(javascript:alert(1))">x</span>'],
  ['<span onclick="alert(1)">x</span>'],
  ['<span style="color:#fff" onmouseover="alert(1)">x</span>'],
  ['<mark style="background-color:expression(alert(1))">x</mark>'],
  ["<img src=x onerror=alert(1)>"],
  ["<script>alert(1)</script>"],
  ['<svg onload="alert(1)"></svg>'],
  ['<span style="color:&#35;fff">x</span>'],
  ['<SPAN STYLE="color:#fff" ONCLICK=x>x</SPAN>'],
  ['<span style="color:#fff">未闭合'],
  ['<span style="color:#fff">跨\n\n段落</span>'],
  ['<a href="javascript:alert(1)">x</a>'],
])("keeps %s as visible text, never markup", (markdown) => {
  const body = new DOMParser().parseFromString(html(markdown), "text/html")
    .body;
  // Only paragraphs: every tag stayed text, no element or attribute came in.
  for (const element of body.querySelectorAll("*")) {
    expect(element.tagName).toBe("P");
    expect(element.attributes).toHaveLength(0);
  }
  // The original characters are all still there, escaped.
  expect(body.textContent.replace(/\s/g, "")).toBe(
    markdown.replace(/\s/g, ""),
  );
});

it("leaves code and unpaired delimiters alone", () => {
  expect(html("`==a==` a === b ==c")).toBe(
    "<p><code>==a==</code> a === b ==c</p>",
  );
  expect(html("<span>x</span>")).toBe("<p>&lt;span&gt;x&lt;/span&gt;</p>");
});

it("prints note colors with their palette hex", () => {
  const page = markdownPrintHTML('<span style="color:#5b9fe8">蓝</span>');
  expect(page).toContain('<span class="note-color" data-note-color="blue">蓝</span>');
  expect(page).toContain('span[data-note-color="blue"] { color: #5b9fe8; }');
});

const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
  vi.unstubAllGlobals();
});

it("renders note HTML in read-only note previews only", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  hosts.push(host);
  document.body.append(host);
  const root = createRoot(host);
  const note = '<span style="color:#e8746b">红</span> <b onclick=x>粗</b>';
  await act(async () =>
    root.render(
      <>
        <MessageMarkdown content={note} literalHtml />
        <MessageMarkdown content={note} />
      </>,
    ),
  );
  const [preview, chat] = host.querySelectorAll(".message-markdown");
  expect(preview!.querySelector('[data-note-color="red"]')?.textContent).toBe(
    "红",
  );
  expect(preview!.querySelector("b")).toBeNull();
  expect(preview!.textContent).toContain("<b onclick=x>粗</b>");
  // Chat messages keep skipping raw HTML as before.
  expect(chat!.querySelector("[data-note-color]")).toBeNull();
  await act(async () => root.unmount());
});

it("opens citation links from rendered notes and keeps them inert elsewhere", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  hosts.push(host);
  document.body.append(host);
  const root = createRoot(host);
  const link = `neoread://open?id=${"a".repeat(32)}&annotation=${"b".repeat(32)}&page=2`;
  const note = `> “quote” ([Ada, 1843, p. 2](${link})) [bad](neoread://open?id=x) [js](javascript:alert(1))`;
  await act(async () =>
    root.render(
      <>
        <MessageMarkdown content={note} literalHtml noteImages />
        <MessageMarkdown content={note} />
      </>,
    ),
  );
  const [preview, chat] = host.querySelectorAll(".message-markdown");
  const chip = preview!.querySelector<HTMLAnchorElement>("a.note-cite-link");
  expect(chip?.getAttribute("href")).toBe(link);
  expect(chip?.textContent).toBe("Ada, 1843, p. 2");
  // Invalid library links and other schemes never become links.
  expect(preview!.querySelectorAll("a")).toHaveLength(1);
  expect(chat!.querySelector("a")).toBeNull();
  await act(async () => chip!.click());
  await vi.waitFor(() => expect(openNoteLink).toHaveBeenCalledWith(link));
  await act(async () => root.unmount());
});
