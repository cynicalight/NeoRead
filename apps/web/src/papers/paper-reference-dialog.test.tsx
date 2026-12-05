// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { api, type PaperReference } from "@neoread/api";
import { useReaderStore, openLibraryDocument } from "../store";
import { importReference } from "./actions";
import { PaperReferenceDialog } from "./PaperReferenceDialog";
import { paper as documentFixture } from "./fixtures";

vi.mock("@neoread/api", () => ({
  api: { lookupPaperReference: vi.fn(), translatePaperReference: vi.fn() },
}));
vi.mock("./actions", () => ({
  importReference: vi.fn(),
  addToCategory: vi.fn(),
}));
vi.mock("../store", async (original) => ({
  ...(await original<typeof import("../store")>()),
  openLibraryDocument: vi.fn(async () => true),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const reference: PaperReference = {
  reference:
    "[81] Shenzhi Wang et al. Beyond the 80/20 Rule. CoRR, abs/2506.01939, 2025.",
  title: "Beyond the 80/20 Rule",
  metadata: {
    arxiv: "2506.01939",
    abstract: "Original abstract.",
    creators: [
      { name: "Shenzhi Wang" },
      { name: "Le Yu" },
      { name: "Chang Gao" },
      { name: "Chujie Zheng" },
    ],
  },
  canTranslate: true,
};
const translated: PaperReference = {
  ...reference,
  metadata: { ...reference.metadata, translatedTitle: "超越 80/20 法则" },
  translatedAbstract: "中文摘要。",
};
let root: Root, host: HTMLDivElement;
const close = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.resetAllMocks();
  useReaderStore.setState({ documents: [], libraryPreferences: {} });
  vi.mocked(api.lookupPaperReference).mockResolvedValue(reference);
  vi.mocked(api.translatePaperReference).mockResolvedValue(translated);
  vi.mocked(openLibraryDocument).mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = () =>
  act(async () =>
    root.render(
      <PaperReferenceDialog documentId="source" label="81" onClose={close} />,
    ),
  );
const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === name,
  )!;

it("shows bibliography, bilingual metadata and expandable authors without importing on open", async () => {
  await render();
  expect(document.querySelector("blockquote")?.textContent).toBe(
    reference.reference,
  );
  for (const text of [
    reference.title,
    "超越 80/20 法则",
    "Original abstract.",
    "中文摘要。",
    "Shenzhi Wang",
  ])
    expect(document.body.textContent).toContain(text);
  expect(api.lookupPaperReference).toHaveBeenCalledWith(
    "source",
    "81",
    expect.any(AbortSignal),
  );
  expect(importReference).not.toHaveBeenCalled();
  await act(async () => button("及其他 1 人").click());
  expect(document.body.textContent).toContain("Chujie Zheng");
});

it("adds the paper once and offers reading the existing library item", async () => {
  let finish!: (value: ReturnType<typeof documentFixture>) => void;
  vi.mocked(importReference).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await act(async () => {
    button("添加到文库").click();
    button("添加到文库")?.click();
  });
  expect(importReference).toHaveBeenCalledExactlyOnceWith("2506.01939", "");
  const imported = documentFixture({ id: "cited" });
  await act(async () => {
    useReaderStore.setState({ documents: [imported] });
    finish(imported);
  });
  expect(document.body.textContent).toContain("已添加到文库");
  await act(async () => button("立即阅读").click());
  expect(openLibraryDocument).toHaveBeenCalledWith(imported);
  expect(close).toHaveBeenCalled();
});

it("keeps original information after translation failure and retries only translation", async () => {
  vi.mocked(api.translatePaperReference).mockRejectedValueOnce(
    new Error("翻译连接暂时不可用"),
  );
  await render();
  expect(document.body.textContent).toContain("Original abstract.");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "翻译连接暂时不可用",
  );
  await act(async () => button("重试翻译").click());
  expect(document.body.textContent).toContain("中文摘要。");
  expect(api.lookupPaperReference).toHaveBeenCalledTimes(1);
  expect(api.translatePaperReference).toHaveBeenCalledTimes(2);
});

it("shows the original metadata when translation is unavailable", async () => {
  vi.mocked(api.lookupPaperReference).mockResolvedValueOnce({
    ...reference,
    canTranslate: false,
  });
  await render();
  expect(document.body.textContent).toContain("Original abstract.");
  expect(document.body.textContent).toContain("配置翻译模型后可查看中文译文");
  expect(button("翻译标题与摘要")).toBeUndefined();
  expect(api.translatePaperReference).not.toHaveBeenCalled();
});

it("aborts lookup on close and ignores its late completion", async () => {
  let finish!: (value: PaperReference) => void;
  vi.mocked(api.lookupPaperReference).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  const signal = vi.mocked(api.lookupPaperReference).mock.calls[0][2];
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await act(async () => finish(reference));
  expect(api.translatePaperReference).not.toHaveBeenCalled();
});

it("aborts an in-flight translation and preserves the original until close", async () => {
  vi.mocked(api.translatePaperReference).mockImplementation(
    () => new Promise(() => {}),
  );
  await render();
  expect(document.body.textContent).toContain("Original abstract.");
  const signal = vi.mocked(api.translatePaperReference).mock.calls[0][2];
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
});
