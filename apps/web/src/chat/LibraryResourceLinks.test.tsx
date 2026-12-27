// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { api, RequestError } from "@neoread/api";
import type { LibraryResourceRef, ToolActivity } from "@neoread/core";
import { toast } from "sonner";
import { openLinkTarget } from "../store";
import {
  GroupedLibraryResourceLinks,
  LibraryResourceScope,
} from "./LibraryResourceLinks";
import { LibraryResourceSession, withEarlierResources } from "./citations";
import { MessageMarkdown } from "./MessageMarkdown";
import { ToolActivities } from "./ToolActivities";

vi.mock(import("../store"), async (importOriginal) => ({
  ...(await importOriginal()),
  openLinkTarget: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
vi.mock("@neoread/api", { spy: true });

const passage: LibraryResourceRef = {
  id: "R1",
  documentId: "other-book",
  kind: "passage",
  title: "参考 EPUB",
  label: "第 3 章",
  href: "EPUB/chapter.xhtml",
  blockId: "epub-block-8",
  contentHash: "0".repeat(64),
};
const annotation: LibraryResourceRef = {
  id: "R2",
  documentId: "other-book",
  kind: "annotation",
  title: "参考 EPUB",
  annotationId: "mark-1",
};
const tool: ToolActivity = {
  id: "call",
  kind: "tool",
  tool: "library_search",
  title: "搜索书库正文",
  status: "completed",
  startedAt: "2026-12-04T00:00:00Z",
  work: { engine: "go" },
  resources: [passage, annotation],
};
const location = {
  type: "epub" as const,
  href: passage.href!,
  blockId: passage.blockId,
  start: 0,
  end: 6,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(openLinkTarget).mockResolvedValue(true);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
});

it("opens report-local evidence alongside session resources without linking unknown sources", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const source = { ...passage, id: "S1", blockId: "corpus:original-8" };
  try {
    vi.mocked(api.resolveLibraryPassage).mockResolvedValue(location);
    await act(async () => root.render(
      <LibraryResourceScope resources={[source, annotation]}>
        <MessageMarkdown content="原文 [S1]、批注 [R2]、未知 [S999]" literalHtml />
      </LibraryResourceScope>,
    ));
    const buttons = host.querySelectorAll<HTMLButtonElement>("button.chat-source-jump");
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0]!.click());
    expect(api.resolveLibraryPassage).toHaveBeenCalledWith(source);
    expect(openLinkTarget).toHaveBeenCalledWith(expect.objectContaining({ id: source.documentId, location }));
    await act(async () => buttons[1]!.click());
    expect(openLinkTarget).toHaveBeenLastCalledWith(expect.objectContaining({ annotation: annotation.annotationId }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens a verified passage from either the Work card or the model reply", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    vi.mocked(api.resolveLibraryPassage).mockResolvedValue(location);
    await act(async () =>
      root.render(
        <LibraryResourceSession value="source-session">
          <ToolActivities tools={[tool]} />
          <LibraryResourceScope tools={[tool]}>
            <MessageMarkdown content="本地出处 [R1]，不存在的编号 [R999]。" />
          </LibraryResourceScope>
        </LibraryResourceSession>,
      ),
    );
    const button = Array.from(host.querySelectorAll("button")).find(
      (node) => node.textContent === "参考 EPUB · 第 3 章",
    );
    expect(button).toBeDefined();
    await act(async () => button!.click());
    const citation = host.querySelector<HTMLButtonElement>(
      'button[aria-label="打开书库资源 R1"]',
    );
    expect(citation).not.toBeNull();
    await act(async () => citation!.click());
    expect(openLinkTarget).toHaveBeenCalledTimes(2);
    expect(openLinkTarget).toHaveBeenNthCalledWith(1, expect.objectContaining({
      id: passage.documentId,
      chatSessionId: "source-session",
    }));
    expect(openLinkTarget).toHaveBeenLastCalledWith({
      id: passage.documentId,
      chatSessionId: "source-session",
      annotation: undefined,
      location,
    });
    expect(
      host.querySelector('button[aria-label="打开书库资源 R999"]'),
    ).toBeNull();
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((node) => node.textContent === "参考 EPUB")!
        .click(),
    );
    expect(openLinkTarget).toHaveBeenLastCalledWith({
      id: annotation.documentId,
      chatSessionId: "source-session",
      annotation: "mark-1",
      location: undefined,
    });
    expect(api.resolveLibraryPassage).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("opens the document without a stale position and explains the fallback", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    vi.mocked(api.resolveLibraryPassage).mockRejectedValue(
      new RequestError("stale", undefined, undefined, 409),
    );
    await act(async () => root.render(<ToolActivities tools={[tool]} />));
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((node) => node.textContent === "参考 EPUB · 第 3 章")!
        .click(),
    );
    expect(openLinkTarget).toHaveBeenCalledExactlyOnceWith({
      id: passage.documentId,
      annotation: undefined,
      location: undefined,
    });
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      "原文位置已失效，已打开文档",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("lets a later answer open a resource returned in an earlier turn", async () => {
  const later: ToolActivity = {
    ...tool,
    id: "later",
    resources: [{ ...annotation, id: "R3", annotationId: "mark-3" }],
  };
  const plain: ToolActivity = { ...tool, id: "plain", resources: undefined };
  const earlier = withEarlierResources([], [tool]);
  expect(withEarlierResources(earlier, [plain])).toBe(earlier);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <LibraryResourceScope tools={withEarlierResources(earlier, [later])}>
          <MessageMarkdown content="上轮的 [R2]，本轮的 [R3]。" />
        </LibraryResourceScope>,
      ),
    );
    for (const [id, annotationId] of [
      ["R2", "mark-1"],
      ["R3", "mark-3"],
    ]) {
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>(
            `button[aria-label="打开书库资源 ${id}"]`,
          )!
          .click(),
      );
      expect(openLinkTarget).toHaveBeenLastCalledWith({
        id: annotation.documentId,
        annotation: annotationId,
        location: undefined,
      });
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("groups cited locations by document and reveals overflow without changing their targets", async () => {
  const fourthPassage = {
    ...passage,
    id: "R5",
    label: "第 7 章",
    href: "EPUB/chapter7.xhtml",
  };
  const resources: LibraryResourceRef[] = [
    passage,
    { id: "R3", kind: "document", documentId: "same-title", title: passage.title },
    annotation,
    { ...passage, id: "R4", label: "第 5 章" },
    { id: "R6", kind: "document", documentId: "third", title: "第三份资料" },
    fourthPassage,
    { id: "R7", kind: "document", documentId: "fourth", title: "第四份资料" },
  ];
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((node) => node.textContent === name);
  const headings = () =>
    [...host.querySelectorAll("h4")].map((node) => node.textContent);
  try {
    vi.mocked(api.resolveLibraryPassage).mockResolvedValue({
      ...location,
      href: fourthPassage.href,
    });
    await act(async () =>
      root.render(<GroupedLibraryResourceLinks resources={resources} />),
    );
    expect(headings()).toEqual([passage.title, passage.title, "第三份资料"]);
    const firstGroup = host.querySelector("h4")!.closest("li")!;
    expect(firstGroup.textContent).toContain("第 3 章");
    expect(firstGroup.textContent).toContain("打开批注");
    expect(firstGroup.textContent).toContain("第 5 章");
    expect(button("第 7 章")).toBeUndefined();
    await act(async () => button("展开其余 1 条参考")!.click());
    await act(async () => button("第 7 章")!.click());
    expect(api.resolveLibraryPassage).toHaveBeenCalledExactlyOnceWith(fourthPassage);
    expect(openLinkTarget).toHaveBeenCalledExactlyOnceWith({
      id: passage.documentId,
      annotation: undefined,
      location: { ...location, href: fourthPassage.href },
    });
    await act(async () => button("收起其余参考")!.click());
    expect(button("第 7 章")).toBeUndefined();
    await act(async () => button("展开其余 1 份资料")!.click());
    expect(headings()).toContain("第四份资料");
    await act(async () => button("收起其余资料")!.click());
    expect(headings()).not.toContain("第四份资料");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
