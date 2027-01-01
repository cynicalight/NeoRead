// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, reportDiagnostic } from "@neoread/api";
import { toast } from "sonner";
import type { Document, LibraryPreferences, Processing } from "@neoread/core";
import {
  loadLibraryPreferences,
  refreshLibrary,
  updateLibraryPreferences,
  useReaderStore,
} from "../store";
import { PaperLibrary } from "./PaperLibrary";
import {
  addTags,
  changePaperLibraryTag,
  deleteCategory,
  renameCategory,
} from "./actions";
import { doubleClickWindow } from "../DetailSheet";
import { LibrarySidebar } from "../LibrarySidebar";
import { usePaperUI } from "./state";
import { savePaperPreferences } from "./actions";
import { showColumn } from "./columns";
import { useAttachments } from "./attachments";
import * as attachments from "./attachments";
import { paper } from "./fixtures";
import { LibrarySidebarResizer } from "../LibrarySidebarResizer";
import { clearPanelMemory } from "../panel-memory";
vi.mock("@neoread/api", () => ({
  randomUUID: () => crypto.randomUUID(),
  reportDiagnostic: vi.fn(),
  api: {
    annotations: vi.fn(async () => []),
    chatSessions: vi.fn(async () => []),
    paperAttachments: vi.fn(async () => []),
    removePaperAttachment: vi.fn(async () => {}),
    snapshotStatus: vi.fn(async () => ({ available: false })),
    journalRankConfig: vi.fn(async () => ({
      enabled: true,
      hasKey: false,
      selected: [],
      available: [],
    })),
    update: vi.fn(async () => ({})),
    lookupMetadata: vi.fn(async () => ({})),
    documents: vi.fn(async () => []),
    trash: vi.fn(async () => []),
    trashDocument: vi.fn(),
    restoreDocument: vi.fn(),
    libraryPreferences: vi.fn(async () => ({})),
    saveLibraryPreferences: vi.fn(async (value) => value),
    changeLibraryTag: vi.fn(async () => ({ changed: 1 })),
    changeLibraryFolder: vi.fn(async () => ({ changed: 1 })),
    documentNote: vi.fn(async () => ({ body: "" })),
    mergeDocuments: vi.fn(async () => ({ trashed: [] })),
    relateDocuments: vi.fn(async () => ({})),
    unrelateDocuments: vi.fn(async () => ({})),
    process: vi.fn(async () => ({})),
    setAssistance: vi.fn(async () => ({})),
    documentLanguage: vi.fn(async () => ({ sameLanguage: false })),
  },
  coverURL: (id: string) => `/covers/${id}`,
  publicationURL: (id: string, path: string) => `/publications/${id}/${path}`,
}));
vi.mock("./AttachmentPreview", () => ({
  default: () => <div role="dialog">Attachment preview</div>,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
const docs: Document[] = [
  paper({
    id: "a",
    title: "Attention Is All You Need",
    folders: ["ML"],
    metadata: {
      creators: [{ given: "Ashish", family: "Vaswani" }],
      date: "2017",
      venue: "NeurIPS",
      abstract: "The dominant sequence transduction models…",
    },
  }),
  paper({ id: "b", title: "Graph Attention Networks", readingStatus: "done" }),
];
const tagIdentities = (...ids: string[]) =>
  ids.map((id) => ({ id, createdAt: docs[0].createdAt }));

let root: Root, host: HTMLDivElement;
const open = vi.fn();
let jobs = new Map<string, Processing>();
const openMany = vi.fn();
function Harness({ navOpen = true }: { navOpen?: boolean } = {}) {
  const documents = useReaderStore((s) => s.documents);
  const trash = useReaderStore((s) => s.trash);
  return (
    <>
      {navOpen && (
        <LibrarySidebar
          library="papers"
          documents={documents}
          jobs={jobs}
          trashCount={0}
          openDocument={open}
          onNewCategory={() => {}}
        />
      )}
      <PaperLibrary
        documents={documents}
        trash={trash}
        jobs={jobs}
        loading={false}
        openDocument={open}
        openDocuments={openMany}
        moveToBooks={() => {}}
      />
    </>
  );
}
beforeEach(async () => {
  clearPanelMemory();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.clearAllMocks();
  vi.mocked(api.paperAttachments).mockResolvedValue([]);
  jobs = new Map();
  useAttachments.setState({
    items: {},
    errors: {},
    uploads: {},
    expanded: new Set(),
    selected: null,
    preview: null,
    adding: null,
  });
  vi.mocked(api.documents).mockImplementation(
    async () => useReaderStore.getState().documents,
  );
  useReaderStore.setState({
    documents: docs,
    trash: [],
    libraryPreferences: { mode: "papers", papers: { sort: "title" } },
  });
  usePaperUI.setState({
    view: "all",
    query: "",
    tagFilter: { tags: [], match: "all" },
    selectedId: null,
    picking: false,
    picked: new Set(),
    anchor: null,
    naming: null,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
it.each(["unmount", "capture loss"])(
  "finishes sidebar resizing on %s and removes its global drag state",
  async (reason) => {
    await act(async () => {
      useReaderStore.setState({
        theme: {
          ...useReaderStore.getState().theme,
          librarySidebarWidth: undefined,
        },
      });
      root.render(
        <div>
          <aside />
          <LibrarySidebarResizer />
        </div>,
      );
    });
    const handle = host.querySelector<HTMLButtonElement>(
      '[aria-label="调整书库侧栏宽度"]',
    )!;
    (handle.previousElementSibling as HTMLElement).getBoundingClientRect = () =>
      new DOMRect(0, 0, 210, 600);
    await act(async () => {
      handle.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 210,
        }),
      );
      handle.dispatchEvent(new MouseEvent("pointermove", { clientX: 230 }));
    });
    expect(document.body.hasAttribute("data-resizing")).toBe(true);
    await act(async () => {
      if (reason === "unmount") root.render(<div />);
      else handle.dispatchEvent(new Event("lostpointercapture"));
    });
    expect(document.body.hasAttribute("data-resizing")).toBe(false);
    expect(useReaderStore.getState().theme.librarySidebarWidth).toBe(230);
    await act(async () => {
      handle.dispatchEvent(new MouseEvent("pointermove", { clientX: 300 }));
      handle.dispatchEvent(new Event("pointerup"));
    });
    expect(useReaderStore.getState().theme.librarySidebarWidth).toBe(230);
  },
);
it("keeps the workbench sidebar width apart and resets it on double-click", async () => {
  await act(async () => {
    useReaderStore.setState({
      theme: {
        ...useReaderStore.getState().theme,
        librarySidebarWidth: 300,
        workbenchSidebarWidth: 320,
      },
    });
    root.render(
      <div>
        <aside />
        <LibrarySidebarResizer
          setting="workbenchSidebarWidth"
          label="调整工作台侧栏宽度"
        />
      </div>,
    );
  });
  const handle = host.querySelector<HTMLButtonElement>(
    '[aria-label="调整工作台侧栏宽度"]',
  )!;
  const parent = handle.parentElement!;
  expect(parent.style.getPropertyValue("--library-sidebar-width")).toBe(
    "320px",
  );
  await act(async () =>
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(parent.style.getPropertyValue("--library-sidebar-width")).toBe("");
  expect(useReaderStore.getState().theme.workbenchSidebarWidth).toBeUndefined();
  expect(useReaderStore.getState().theme.librarySidebarWidth).toBe(300);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const row = (title: string) =>
  host.querySelector<HTMLElement>(`[aria-label="${title}"][data-paper-id]`)!;
const navButton = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>(".paper-nav-item")].find((b) =>
    b.textContent?.includes(label),
  )!;
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  )!;

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === label,
  )!;

it("keeps a selected tag removable after its last paper loses the tag", async () => {
  await act(async () => {
    useReaderStore.setState({
      documents: [
        { ...docs[0], tags: ["Draft"] },
        { ...docs[1], tags: ["Keep"] },
      ],
      libraryPreferences: { papers: { layout: "table", columns: ["tags"] } },
    });
    usePaperUI.setState({ tagFilter: { tags: ["Draft"], match: "any" } });
  });
  await act(async () => row(docs[0].title).click());
  await act(async () => button("删除标签 Draft").click());
  expect(api.update).toHaveBeenCalledWith("a", {
    tags: [],
    expectedTags: ["Draft"],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });

  await act(async () => button("按标签筛选").click());
  const popover = document.querySelector('[data-slot="popover-content"]')!;
  const tagOption = (name: string) =>
    popover.querySelector<HTMLButtonElement>(`[aria-label="筛选标签 ${name}"]`)!;
  const allTags = [...popover.querySelectorAll("button")].find(
    (control) => control.textContent === "显示全部标签",
  )!;
  await act(async () => allTags.click());
  expect(tagOption("Draft")?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => tagOption("Keep").click());
  expect(usePaperUI.getState().tagFilter.tags).toEqual(["Draft", "Keep"]);
  await act(async () => tagOption("Draft").click());
  expect(usePaperUI.getState().tagFilter.tags).toEqual(["Keep"]);
  expect(row(docs[1].title)).not.toBeNull();
});

it("reloads tags after losing the acknowledgement of a library-wide removal", async () => {
  const stale = { ...docs[0], tags: ["Draft"] };
  await act(async () => useReaderStore.setState({ documents: [stale] }));
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
    new TypeError("lost response"),
  );
  vi.mocked(api.documents).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await expect(
      changePaperLibraryTag("Draft", undefined, tagIdentities(stale.id)),
    ).rejects.toThrow("lost response");
  });
  expect(reportDiagnostic).toHaveBeenCalledWith({
    event: "paper.tag_change.failed",
    level: "error",
    operation: "remove",
    reasonCode: "change_failed",
    documentsRefresh: "failed",
    trashRefresh: "reloaded",
  });
  vi.mocked(api.documents).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    expect(await addTags([stale], ["Keep"])).toBe(0);
  });
  expect(api.update).not.toHaveBeenCalled();
  vi.mocked(api.documents).mockResolvedValueOnce([{ ...stale, tags: [] }]);
  await act(async () => {
    expect(await addTags([stale], ["Keep"])).toBe(1);
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith(stale.id, {
    tags: ["Keep"],
    expectedTags: [],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });
});

it("finishes a pending batch tag save before removing another tag from the library", async () => {
  let savedPapers = docs.map((doc) => ({ ...doc, tags: ["Draft"] }));
  let resumeWrite!: () => void;
  const pendingWrite = new Promise<void>((resolve) => {
    resumeWrite = resolve;
  });
  function saveTags(id: string, tags: string[]) {
    const saved = { ...savedPapers.find((doc) => doc.id === id)!, tags };
    savedPapers = savedPapers.map((doc) => (doc.id === id ? saved : doc));
    return saved;
  }
  vi.mocked(api.documents).mockImplementation(async () => savedPapers);
  vi.mocked(api.update)
    .mockImplementationOnce(async (id, patch) => saveTags(id, patch.tags!))
    .mockImplementationOnce(async (id, patch) => {
      await pendingWrite;
      return saveTags(id, patch.tags!);
    })
    .mockImplementationOnce(async (id, patch) => saveTags(id, patch.tags!));
  vi.mocked(api.changeLibraryTag).mockImplementationOnce(async () => {
    savedPapers = savedPapers.map((doc) => ({
      ...doc,
      tags: doc.tags.filter((tag) => tag !== "Draft"),
    }));
    return { changed: savedPapers.length };
  });
  await act(async () => {
    useReaderStore.setState({
      documents: savedPapers,
      libraryPreferences: { papers: { layout: "table", columns: ["tags"] } },
    });
  });

  let adding!: Promise<number>;
  let laterEdit: Promise<number> | undefined;
  let removalStartedEarly: boolean;
  try {
    await act(async () => {
      adding = addTags(savedPapers, ["Keep", "Read", "keep"]);
    });
    expect(api.update).toHaveBeenCalledTimes(2);
    await act(async () => button("按标签筛选").click());
    const remove = document.querySelector<HTMLButtonElement>(
      '[aria-label="从论文库移除标签 #Draft"]',
    )!;
    await act(async () => remove.click());
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((control) => control.textContent === "确认移除")!;
    await act(async () => confirm.click());
    removalStartedEarly = vi.mocked(api.changeLibraryTag).mock.calls.length > 0;
    await act(async () => {
      laterEdit = addTags([savedPapers[1]], ["Later"]);
    });
  } finally {
    await act(async () => {
      resumeWrite();
      await adding;
      await laterEdit;
    });
  }
  expect(removalStartedEarly).toBe(false);
  expect(api.changeLibraryTag).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "Draft",
    undefined,
    { expectedDocuments: tagIdentities("a", "b") },
  );
  expect(savedPapers.map((doc) => doc.tags)).toEqual([
    ["Keep", "Read"],
    ["Keep", "Read", "Later"],
  ]);
});

it("confirms library-wide paper tag removal across views, with the count and referenced smart categories", async () => {
  expect(button("管理论文标签")).toBeUndefined();
  const papers = Array.from({ length: 30 }, (_, i) =>
    paper({
      id: String(i),
      title: `Paper ${i}`,
      tags: i < 12 ? ["Draft", "Keep"] : [],
    }),
  );
  await act(async () => {
    useReaderStore.setState({
      documents: papers.slice(1),
      trash: [papers[0]],
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["tags"],
          smartCategories: [
            ...Array.from({ length: 30 }, (_, i) => ({
              id: "draft-" + i,
              name: "待审论文智能分类 " + i,
              tags: ["draft", "Keep"],
            })),
            { id: "b", name: "已审", tags: ["Keep"] },
          ],
        },
      },
    });
    usePaperUI.setState({
      query: "Paper 29",
      tagFilter: { tags: [], match: "any" },
    });
  });
  const inDialog = (label: string) =>
    [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((b) => b.textContent?.trim() === label)!;
  const selectDraft = async () => {
    const trigger = button("按标签筛选");
    await act(async () => trigger.click());
    const popover = document.querySelector('[data-slot="popover-content"]')!;
    expect(popover.textContent).toContain("当前范围暂无标签");
    const manage = [...popover.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "显示全部标签",
    );
    expect(manage).toBeDefined();
    await act(async () => manage!.click());
    const remove = popover.querySelector<HTMLButtonElement>(
      '[aria-label="从论文库移除标签 #Draft"]',
    )!;
    expect(remove).toBeDefined();
    await act(async () => remove.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const confirmation =
      document.querySelector('[role="dialog"]')!.textContent!;
    expect(
      document.querySelector('[data-slot="dialog-title"]')?.textContent,
    ).toBe("移除标签 #Draft");
    expect(confirmation).toContain("12 篇论文用了这个标签，其中 1 篇在回收站");
    const details = document.querySelector(
      '[role="region"][aria-label="相关论文和智能分类"]',
    );
    expect(details?.textContent).toContain("待审论文智能分类 29");
    expect(details?.querySelectorAll(":scope > ul > li")).toHaveLength(12);
    expect(details?.textContent).toContain("回收站");
    expect(details?.contains(inDialog("确认移除"))).toBe(false);
    expect(confirmation).not.toContain("已审");
    const references = details?.querySelector<HTMLDetailsElement>("details");
    expect(references?.open).toBe(false);
    expect(references?.querySelector("summary")?.textContent).toContain(
      "30 个智能分类按这个标签筛选",
    );
    expect(references?.querySelectorAll("li")).toHaveLength(30);
    expect(references?.textContent).toContain("保留原来的筛选条件");
  };
  await selectDraft();
  await act(async () => inDialog("Close").click());
  expect(api.changeLibraryTag).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(button("按标签筛选")),
  );
  for (const [title, id, view] of [
    ["Paper 1", "1", "all"],
    ["Paper 0", "0", "trash"],
  ] as const) {
    await selectDraft();
    const preview = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button'),
    ).find((button) => button.textContent?.startsWith(title));
    expect(preview).toBeDefined();
    await act(async () => preview!.click());
    expect(api.changeLibraryTag).not.toHaveBeenCalled();
    expect(usePaperUI.getState().view).toBe(view);
    if (view === "all") {
      expect(usePaperUI.getState().selectedId).toBe(id);
      expect(document.querySelector(".paper-detail")?.textContent).toContain(
        title,
      );
    } else {
      await vi.waitFor(() =>
        expect(document.activeElement?.getAttribute("data-trash-id")).toBe(id),
      );
    }
    await act(async () =>
      usePaperUI.setState({ selectedId: null, view: "all", query: "Paper 29" }),
    );
  }
  await selectDraft();
  await act(async () =>
    usePaperUI
      .getState()
      .setTagFilter({ tags: ["Keep", "draft"], match: "any" }),
  );
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
    new Error("使用这个标签的论文有变化，请核对列表后再确认"),
  );
  await act(async () => inDialog("确认移除").click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(usePaperUI.getState().tagFilter.tags).toEqual(["Keep", "draft"]);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
    "11 篇",
  );
  vi.mocked(api.changeLibraryTag).mockResolvedValueOnce({ changed: 11 });
  await act(async () => inDialog("确认移除").click());
  expect(api.changeLibraryTag).toHaveBeenLastCalledWith(
    "papers",
    "Draft",
    undefined,
    {
      expectedDocuments: tagIdentities(
        ...Array.from({ length: 11 }, (_, i) => String(i + 1)),
      ),
    },
  );
  expect(api.update).not.toHaveBeenCalled();
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(usePaperUI.getState().tagFilter).toEqual({
    tags: ["Keep"],
    match: "any",
  });
});

it("renames a paper tag from its preview and keeps the active filter", async () => {
  const trashed = paper({
    id: "trash",
    title: "Trashed paper",
    tags: ["draft"],
  });
  const preferences = {
    papers: {
      layout: "table",
      columns: ["tags"],
      smartCategories: [{ id: "draft", name: "Draft papers", tags: ["Draft"] }],
    },
  } satisfies LibraryPreferences;
  await act(async () => {
    useReaderStore.setState({
      documents: [{ ...docs[0], tags: ["Draft", "Keep"] }],
      trash: [trashed],
      libraryPreferences: preferences,
    });
    usePaperUI.setState({ tagFilter: { tags: ["Draft"], match: "any" } });
  });
  await act(async () => button("按标签筛选").click());
  const rename = document.querySelector<HTMLButtonElement>(
    '[aria-label="重命名标签 #Draft"]',
  );
  expect(rename!.querySelector("svg.lucide-pencil")).not.toBeNull();
  await act(async () => rename!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('[data-slot="dialog-title"]')?.textContent).toBe(
    "重命名标签 #Draft",
  );
  const name = dialog.querySelector<HTMLInputElement>("input")!;
  const confirm = [...dialog.querySelectorAll("button")].find(
    (control) => control.textContent === "确认改名",
  )!;
  expect(confirm.closest('[data-slot="dialog-footer"]')?.classList).toContain(
    "flex-col",
  );
  expect(name.value).toBe("Draft");
  expect(dialog.textContent).toContain(docs[0].title);
  expect(dialog.textContent).toContain(trashed.title);
  expect(dialog.textContent).toContain("这些分类会按新标签筛选");
  const enterName = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(name, value);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await enterName("keep");
  await act(async () => confirm.click());
  expect(dialog.textContent).toContain("已经有这个标签了，请换个名字");
  expect(api.changeLibraryTag).not.toHaveBeenCalled();
  await enterName("  Final  ");
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce({
    papers: {
      ...preferences.papers,
      smartCategories: [{ id: "draft", name: "Draft papers", tags: ["Final"] }],
    },
  });
  vi.mocked(api.changeLibraryTag).mockResolvedValueOnce({ changed: 2 });
  vi.mocked(api.trash).mockResolvedValueOnce([{ ...trashed, tags: ["Final"] }]);
  await act(async () => confirm.click());
  expect(api.changeLibraryTag).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "Draft",
    "Final",
    { expectedDocuments: tagIdentities("a", "trash") },
  );
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(usePaperUI.getState().tagFilter.tags).toEqual(["Final"]);
  expect(useReaderStore.getState().documents[0].tags).toEqual([
    "Final",
    "Keep",
  ]);
  expect(useReaderStore.getState().trash[0].tags).toEqual(["Final"]);
  expect(
    useReaderStore.getState().libraryPreferences.papers?.smartCategories?.[0]
      .tags,
  ).toEqual(["Final"]);
});

it("keeps legacy preferences and filters when changing only tag case", async () => {
  const prefs = { columns: ["tags"], sort: "title" } satisfies NonNullable<
    LibraryPreferences["papers"]
  >;
  await act(async () => {
    useReaderStore.setState({
      documents: [{ ...docs[0], tags: ["Draft"] }],
      libraryPreferences: { papers: prefs },
    });
    usePaperUI.setState({
      view: "tag:draft",
      tagFilter: { tags: ["draft"], match: "all" },
    });
  });
  await act(async () => button("按标签筛选").click());
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="重命名标签 #Draft"]')!
      .click(),
  );
  const input = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "DRAFT");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce({ papers: prefs });
  await act(async () => input.form!.requestSubmit());
  expect(api.changeLibraryTag).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "Draft",
    "DRAFT",
    { expectedDocuments: tagIdentities("a") },
  );
  expect(usePaperUI.getState().view).toBe("tag:DRAFT");
  expect(usePaperUI.getState().tagFilter).toEqual({
    tags: ["DRAFT"],
    match: "all",
  });
  expect(useReaderStore.getState().libraryPreferences).toEqual({
    papers: prefs,
  });
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
});

it("shows details on click and saves an edited field as manual metadata", async () => {
  await act(async () => row("Attention Is All You Need").click());
  const detail = host.querySelector(".paper-detail")!;
  const venue = detail.querySelector<HTMLInputElement>('[aria-label="出处"]')!;
  expect(venue.value).toBe("NeurIPS");
  venue.value = "NIPS 2017";
  await act(async () => {
    venue.focus();
    venue.blur();
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith("a", {
    metadata: { venue: "NIPS 2017" },
  });
});

it("hides empty publication fields while keeping filled fields visible", async () => {
  await act(async () => row("Attention Is All You Need").click());
  const detail = host.querySelector(".paper-detail")!;
  expect(detail.querySelector('[aria-label="出处"]')).not.toBeNull();
  expect(detail.querySelector('[aria-label="卷"]')).toBeNull();
  expect(detail.querySelector('[aria-label="短标题"]')).toBeNull();
  expect(host.textContent).not.toContain("展开空字段");
});

it.each([
  ["Neural Information Processing Systems", "NeurIPS"],
  ["International Conference on Machine Learning", "ICML"],
  ["International Conference on Learning Representations", "ICLR"],
])(
  "shares the inferred abbreviation for %s between table and details",
  async (venue, short) => {
    await act(async () =>
      useReaderStore.setState({
        documents: [{ ...docs[0], metadata: { venue } }],
        libraryPreferences: {
          mode: "papers",
          papers: { layout: "table", columns: ["venue"] },
        },
      }),
    );
    expect(
      row(docs[0].title).querySelector('[data-column="venue"]')?.textContent,
    ).toBe(short);
    await act(async () => row(docs[0].title).click());
    const input = host.querySelector<HTMLInputElement>(
      '[aria-label="出处简称"]',
    )!;
    expect(input.value).toBe(short);
    await act(async () => {
      input.focus();
      input.blur();
    });
    expect(api.update).not.toHaveBeenCalled();
    expect(
      useReaderStore.getState().documents[0].metadata.venueShort,
    ).toBeUndefined();
    expect(
      host.querySelector<HTMLInputElement>('[aria-label="出处"]')?.value,
    ).toBe(venue);
  },
);

it("shares manual edits, clearing and new-venue inference between table and details", async () => {
  const venue = "Neural Information Processing Systems";
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], metadata: { venue } }],
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["venue"] },
      },
    }),
  );
  await act(async () => row(docs[0].title).click());
  const cell = () => row(docs[0].title).querySelector('[data-column="venue"]')!;
  const edit = async (name: string, value: string, saved: Document) => {
    vi.mocked(api.documents).mockResolvedValueOnce([saved]);
    const input = host.querySelector<HTMLInputElement>(
      `[aria-label="${name}"]`,
    )!;
    input.value = value;
    await act(async () => {
      input.focus();
      input.blur();
    });
  };
  const edited = {
    ...docs[0],
    metadata: {
      venue,
      venueShort: "NIPS 2017",
      sources: { venueShort: "manual" as const },
    },
  };
  await edit("出处简称", "NIPS 2017", edited);
  expect(cell().textContent).toBe("NIPS 2017");
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="出处简称"]')?.value,
  ).toBe("NIPS 2017");
  await edit("出处简称", "", {
    ...edited,
    metadata: { ...edited.metadata, venueShort: "" },
  });
  expect(cell().textContent).toBe(venue);
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="出处简称"]')?.value,
  ).toBe("");
  const changed = {
    ...docs[0],
    metadata: { venue: "International Conference on Machine Learning" },
  };
  await edit("出处", changed.metadata.venue, changed);
  expect(cell().textContent).toBe("ICML");
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="出处简称"]')?.value,
  ).toBe("ICML");
  expect(
    useReaderStore.getState().documents[0].metadata.venueShort,
  ).toBeUndefined();
});

it("shows, edits and clears an unknown venue abbreviation without changing the venue", async () => {
  const venue = "International Conference on Uncatalogued Research";
  await act(async () =>
    useReaderStore.setState({
      documents: [
        {
          ...docs[0],
          metadata: { venue, venueShort: "ICUR" },
        },
        docs[1],
      ],
    }),
  );
  await act(async () => row("Attention Is All You Need").click());
  const detail = host.querySelector(".paper-detail")!;
  const abbreviation = () =>
    detail.querySelector<HTMLInputElement>('[aria-label="出处简称"]');
  const edit = async (value: string) => {
    const input = abbreviation()!;
    input.value = value;
    await act(async () => {
      input.focus();
      input.blur();
    });
  };
  expect(abbreviation()?.value).toBe("ICUR");
  await edit("ICUR 2026");
  expect(api.update).toHaveBeenLastCalledWith("a", {
    metadata: { venueShort: "ICUR 2026" },
  });
  expect(abbreviation()?.value).toBe("ICUR 2026");
  expect(useReaderStore.getState().documents[0].metadata.venue).toBe(venue);
  expect(
    detail.querySelector<HTMLInputElement>('[aria-label="出处"]')?.value,
  ).toBe(venue);

  await edit("");
  expect(api.update).toHaveBeenLastCalledWith("a", {
    metadata: { venueShort: "" },
  });
  expect(useReaderStore.getState().documents[0].metadata.venueShort).toBe("");
  expect(abbreviation()?.value).toBe("");
  await edit("ICUR");
  expect(api.update).toHaveBeenLastCalledWith("a", {
    metadata: { venueShort: "ICUR" },
  });
  expect(abbreviation()?.value).toBe("ICUR");
  expect(useReaderStore.getState().documents[0].metadata.venue).toBe(venue);
});

it("reports a rejected short-only edit through normal save feedback", async () => {
  await act(async () => row("Graph Attention Networks").click());
  const detail = host.querySelector(".paper-detail")!;
  expect(
    detail.querySelector<HTMLInputElement>('[aria-label="出处"]')?.value,
  ).toBe("");
  const input = detail.querySelector<HTMLInputElement>(
    '[aria-label="出处简称"]',
  )!;
  vi.mocked(api.update).mockRejectedValueOnce(new Error("请先填写出处"));
  vi.mocked(api.documents).mockResolvedValueOnce(docs);
  input.value = "ICUR";
  await act(async () => {
    input.focus();
    input.blur();
  });
  expect(api.update).toHaveBeenLastCalledWith("b", {
    metadata: { venueShort: "ICUR" },
  });
  expect(toast.error).toHaveBeenCalledWith("1 篇未能保存：请先填写出处");
  expect(
    useReaderStore.getState().documents[1].metadata.venueShort,
  ).toBeUndefined();
  expect(
    detail.querySelector<HTMLInputElement>('[aria-label="出处简称"]')?.value,
  ).toBe("");
});

it("selects all visible papers and changes their status together", async () => {
  await act(async () =>
    row("Attention Is All You Need").dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }),
    ),
  );
  expect(host.textContent).toContain("已选 2 篇");
  await act(async () => row("Attention Is All You Need").click());
  expect(host.textContent).toContain("已选 1 篇");
  const star = [...host.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === "星标",
  )!;
  await act(async () => star.click());
  expect(api.update).toHaveBeenCalledExactlyOnceWith("b", { favorite: true });
});

it("leaves batch mode after selected papers move to the trash", async () => {
  vi.mocked(api.trashDocument).mockResolvedValue(docs[0]);
  await act(async () => button("批量").click());
  await act(async () => row("Attention Is All You Need").click());
  expect(host.textContent).toContain("已选 1 篇");

  await act(async () => button("移到回收站").click());

  expect(usePaperUI.getState().picking).toBe(false);
  expect(usePaperUI.getState().picked.size).toBe(0);
  expect(button("批量")).toBeDefined();
});

it("leaves batch mode after trashing selected papers from their context menu", async () => {
  vi.mocked(api.trashDocument).mockResolvedValue(docs[0]);
  await act(async () => button("批量").click());
  await act(async () => row("Attention Is All You Need").click());
  await act(async () =>
    row("Attention Is All You Need").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  const trash = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((item) => item.textContent?.includes("移到回收站"))!;

  await act(async () => trash.click());

  expect(usePaperUI.getState().picking).toBe(false);
  expect(usePaperUI.getState().picked.size).toBe(0);
});

it("keeps failed papers selected in batch mode for retry", async () => {
  await act(async () =>
    row("Attention Is All You Need").dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }),
    ),
  );
  vi.mocked(api.trashDocument).mockImplementation(async (id) => {
    if (id === "b") throw Error("offline");
    return docs[0];
  });

  await act(async () => button("移到回收站").click());

  expect(usePaperUI.getState().picking).toBe(true);
  expect([...usePaperUI.getState().picked]).toEqual(["b"]);
  expect(host.textContent).toContain("已选 1 篇");
});

it("renames a category everywhere through the library endpoint", async () => {
  await act(async () =>
    navButton("ML").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  const rename = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((item) => item.textContent === "改名")!;
  await act(async () => rename.click());
  const input = host.querySelector<HTMLInputElement>('[aria-label="分类名"]')!;
  input.value = "Machine learning";
  await act(async () =>
    input.form!.dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true }),
    ),
  );
  expect(api.changeLibraryFolder).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "ML",
    "Machine learning",
    expect.anything(),
    expect.any(Object),
  );
});

it("shows subcategories under their parent and renames only the leaf", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], folders: ["ML/Vision"] }, docs[1]],
    }),
  );
  expect(navButton("ML").textContent).toContain("1");
  await act(async () => navButton("ML").click());
  expect(host.querySelectorAll("[data-paper-id]")).toHaveLength(1);
  await act(async () =>
    navButton("Vision").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  const rename = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((item) => item.textContent === "改名")!;
  await act(async () => rename.click());
  const input = host.querySelector<HTMLInputElement>('[aria-label="分类名"]')!;
  expect(input.value).toBe("Vision");
  input.value = "CV";
  await act(async () =>
    input.form!.dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true }),
    ),
  );
  expect(api.changeLibraryFolder).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "ML/Vision",
    "ML/CV",
    expect.objectContaining({ categories: ["ML", "ML/CV"] }),
    expect.any(Object),
  );
  const twisty = host.querySelector<HTMLButtonElement>(
    '[aria-label="折叠“ML”"]',
  )!;
  await act(async () => twisty.click());
  expect(api.saveLibraryPreferences).toHaveBeenCalledWith(
    expect.objectContaining({
      papers: expect.objectContaining({ collapsed: ["ML"] }),
    }),
    expect.any(Object),
  );
});

it("merges duplicates into the version with the reading work", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [
        { ...docs[0], metadata: { ...docs[0].metadata, doi: "10.1/x" } },
        paper({
          id: "c",
          title: "Attention is all you need (preprint)",
          noteCount: 3,
          metadata: { doi: "10.1/X" },
        }),
        docs[1],
      ],
    }),
  );
  await act(async () => navButton("重复的论文").click());
  expect(host.querySelectorAll("[data-paper-id]")).toHaveLength(2);
  const merge = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "合并…",
  )!;
  await act(async () => merge.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(
    dialog
      .querySelector('[role="radio"][aria-checked="true"]')
      ?.closest("label")?.textContent,
  ).toContain("preprint");
  const confirm = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent === "合并",
  )!;
  await act(async () => confirm.click());
  expect(api.mergeDocuments).toHaveBeenCalledExactlyOnceWith("c", ["a"]);
});

it("toggles a colored category with its number key", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          sort: "title",
          colorCategories: [
            { name: "Todo", color: "#e5534b" },
            { name: "ML", color: "#4a8fe0" },
          ],
        },
      },
    }),
  );
  expect(
    row("Attention Is All You Need")
      .querySelector(".paper-row-colors")
      ?.getAttribute("aria-label"),
  ).toBe("ML");
  await act(async () => row("Graph Attention Networks").click());
  await act(async () =>
    row("Graph Attention Networks").dispatchEvent(
      new KeyboardEvent("keydown", { key: "1", bubbles: true }),
    ),
  );
  expect(api.update).toHaveBeenCalledExactlyOnceWith("b", {
    folders: ["Todo"],
    expectedFolders: [],
  });
});

it("links related papers from the detail panel", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], related: ["b", "gone"] }, docs[1]],
    }),
  );
  await act(async () => row("Attention Is All You Need").click());
  const section = host.querySelector(".paper-related")!;
  expect(section.textContent).toContain("Graph Attention Networks");
  await act(async () =>
    section
      .querySelector<HTMLButtonElement>(
        '[aria-label="取消关联 Graph Attention Networks"]',
      )!
      .click(),
  );
  expect(api.unrelateDocuments).toHaveBeenCalledExactlyOnceWith("a", "b");
});

it("edits authors as capsules", async () => {
  await act(async () => row("Attention Is All You Need").click());
  const detail = host.querySelector(".paper-detail")!;
  expect(detail.textContent).not.toContain("论文详情");
  const add = detail.querySelector<HTMLButtonElement>(
    'button[aria-label="添加作者"]',
  )!;
  await act(async () => add.click());
  const input = detail.querySelector<HTMLInputElement>(
    'input[aria-label="添加作者"]',
  )!;
  input.value = "Shazeer, Noam";
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  expect(api.update).toHaveBeenLastCalledWith("a", {
    metadata: {
      creators: [
        { given: "Ashish", family: "Vaswani" },
        { family: "Shazeer", given: "Noam" },
      ],
    },
  });
  await act(async () =>
    detail
      .querySelector<HTMLButtonElement>(
        'button[aria-label="删除作者 Ashish Vaswani"]',
      )!
      .click(),
  );
  expect(api.update).toHaveBeenLastCalledWith("a", {
    metadata: { creators: [{ family: "Shazeer", given: "Noam" }] },
  });
});

it("offers existing tags when adding one from the detail panel", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], tags: ["Transformer", "NLP"] }, docs[1]],
    }),
  );
  await act(async () => row("Graph Attention Networks").click());
  await waitOutDoubleClick();
  const detail = host.querySelector(".paper-detail")!;
  await act(async () =>
    detail
      .querySelector<HTMLButtonElement>('button[aria-label="添加标签"]')!
      .click(),
  );
  const dialog = document.querySelector('[role="dialog"]:not(.detail-sheet)')!;
  const suggestion = [
    ...dialog.querySelectorAll<HTMLButtonElement>("button"),
  ].find((b) => b.textContent === "#Transformer")!;
  await act(async () => suggestion.click());
  expect(api.update).not.toHaveBeenCalled();
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(api.update).toHaveBeenLastCalledWith("b", {
    tags: ["Transformer"],
    expectedTags: [],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });
});

it("tags a paper and collects it in a smart tag category", async () => {
  await act(async () => row("Graph Attention Networks").click());
  await waitOutDoubleClick();
  const detail = host.querySelector(".paper-detail")!;
  await act(async () =>
    detail
      .querySelector<HTMLButtonElement>('button[aria-label="添加标签"]')!
      .click(),
  );
  const dialog = document.querySelector('[role="dialog"]:not(.detail-sheet)')!;
  const input = dialog.querySelector<HTMLInputElement>(
    'input[aria-label="标签名"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "#GNN");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // Moving focus to the explicit submit button must not dismiss or save the editor.
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.focus(),
  );
  expect(document.querySelector('[role="dialog"]:not(.detail-sheet)')).toBe(
    dialog,
  );
  expect(input.value).toBe("#GNN");
  expect(api.update).not.toHaveBeenCalled();
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(api.update).toHaveBeenLastCalledWith("b", {
    tags: ["GNN"],
    expectedTags: [],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });
  await act(async () =>
    useReaderStore.setState({
      documents: [docs[0], { ...docs[1], tags: ["GNN"] }],
      libraryPreferences: {
        mode: "papers",
        papers: {
          sort: "title",
          smartCategories: [{ id: "s", name: "图网络", tags: ["gnn"] }],
        },
      },
    }),
  );
  await act(async () => navButton("图网络").click());
  expect(host.querySelector(".library-title")?.textContent).toBe("图网络");
  expect(host.querySelectorAll("[data-paper-id]")).toHaveLength(1);
});

it.each(["card", "table"] as const)(
  "retries a failed translation in %s view without opening the paper or posting twice",
  async (layout) => {
    jobs = new Map([
      [
        "a",
        {
          documentId: "a",
          phase: "translating",
          status: "failed",
          pagesDone: 20,
          pagesTotal: 20,
          translationsDone: 5,
          translationsTotal: 20,
          detail: "翻译失败",
          updatedAt: "2026-10-08T00:00:00Z",
        },
      ],
    ]);
    await act(async () => {
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: { layout, columns: ["year"] },
        },
      });
      root.render(<Harness />);
    });
    const retry = row(
      "Attention Is All You Need",
    ).querySelector<HTMLButtonElement>('[aria-label="重试翻译"]')!;
    expect(retry).not.toBeNull();
    if (layout === "card") {
      const frame = row("Attention Is All You Need").querySelector(
        ".paper-cover-frame",
      )!;
      expect(frame.querySelector(".cover-processing")?.contains(retry)).toBe(
        true,
      );
      expect(
        row("Attention Is All You Need").querySelector(
          '.book-progress[role="progressbar"]',
        ),
      ).not.toBeNull();
      expect(frame.querySelector('[aria-label$="的更多操作"]')).toBeNull();
    }
    await act(async () => {
      retry.click();
      retry.click();
    });
    expect(api.process).toHaveBeenCalledExactlyOnceWith("a");
    expect(retry.disabled).toBe(true);
    expect(usePaperUI.getState().selectedId).toBeNull();
    expect(open).not.toHaveBeenCalled();
  },
);

it.each(["card", "table"] as const)(
  "shows an icon-only parsing retry beside the failure in %s view",
  async (layout) => {
    jobs = new Map([
      [
        "a",
        {
          documentId: "a",
          phase: "learning",
          status: "failed",
          pagesDone: 2,
          pagesTotal: 20,
          translationsDone: 0,
          translationsTotal: 0,
          detail: "解析失败",
          updatedAt: "2026-10-08T00:00:00Z",
        },
      ],
    ]);
    await act(async () => {
      useReaderStore.setState({
        libraryPreferences: { mode: "papers", papers: { layout } },
      });
      root.render(<Harness />);
    });
    const paper = row("Attention Is All You Need");
    const retry = paper.querySelector<HTMLButtonElement>(
      '[aria-label="重试解析"]',
    )!;
    expect(retry.textContent).toBe("");
    expect(retry.parentElement?.textContent).toContain("解析失败");
    await act(async () => {
      retry.click();
      retry.click();
    });
    expect(api.process).toHaveBeenCalledExactlyOnceWith("a");
    expect(retry.disabled).toBe(true);
    expect(open).not.toHaveBeenCalled();
  },
);

const prefs = () => useReaderStore.getState().libraryPreferences.papers ?? {};
it("shows the reading status and file size under a paper cover", async () => {
  await act(async () => {
    useReaderStore.setState({
      documents: [
        paper({
          id: "read",
          title: "Read paper",
          readingStatus: "reading",
          percentage: 1,
          size: 2 * 1024 * 1024,
        }),
        paper({
          id: "new",
          title: "New paper",
          readingStatus: "done",
          percentage: 0,
          size: 1024 * 1024,
        }),
      ],
      libraryPreferences: { mode: "papers", papers: { layout: "card" } },
    });
    root.render(<Harness />);
  });
  expect(row("Read paper").querySelector(".book-status")?.textContent).toBe(
    "在读 · 100%2.0 MB",
  );
  expect(row("New paper").querySelector(".book-status")?.textContent).toBe(
    "已读 · 0%1.0 MB",
  );
});
const press = (target: Element, type: string, clientX = 0) =>
  act(async () => {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, button: 0, clientX }),
    );
  });
const waitOutDoubleClick = () =>
  act(() => new Promise((done) => setTimeout(done, doubleClickWindow + 20)));

const fakeWidths = (widths: Record<string, number>) =>
  vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      if (this.classList.contains("paper-column-heading")) {
        const column = this.closest<HTMLElement>("th")?.dataset.column;
        return {
          width: widths[`minimum:${column}`] ?? (column === "title" ? 160 : 48),
        } as DOMRect;
      }
      const key =
        (this as HTMLElement).dataset?.column ??
        (this.classList.contains("detail-sheet")
          ? "detail"
          : this.getAttribute("aria-hidden") === "true"
            ? "filler"
            : "");
      return { width: widths[key] ?? 0 } as DOMRect;
    });

it("closes the detail panel when pressing empty library space", async () => {
  await act(async () => usePaperUI.setState({ selectedId: "a" }));
  await press(host.querySelector(".paper-detail")!, "pointerdown");
  expect(usePaperUI.getState().selectedId).toBe("a");
  await press(host.querySelector(".paper-list-pane")!, "pointerdown");
  expect(usePaperUI.getState().selectedId).toBeNull();
  expect(host.querySelector(".paper-detail")).toBeNull();
});

it.each([924, 564])(
  "refits a saved %ipx title after returning from trash and toggling details",
  async (title) => {
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class extends ResizeObserver {
        private table?: Element;
        constructor(private notify: () => void) {
          super(notify);
        }
        observe(node: Element) {
          if (!node.matches(".paper-table")) return;
          this.table = node;
          observers.set(node, this.notify);
        }
        disconnect() {
          if (this.table) observers.delete(this.table);
        }
      },
    );
    let space = 1000;
    const width = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".paper-table") && this.isConnected ? space : 0;
      });
    const table = () => host.querySelector<HTMLElement>(".paper-table")!;
    const expectFit = () => {
      const cells = table().querySelectorAll<HTMLElement>("th[data-column]");
      const used = [...cells].reduce(
        (sum, cell) => sum + parseFloat(cell.style.width),
        0,
      );
      // Two rounded columns and the trailing 32px menu should fill the list.
      expect.soft(used + 32).toBeLessThanOrEqual(space);
      expect.soft(used + 32).toBeGreaterThanOrEqual(space - 1);
    };
    try {
      const columnWidths = { title, authors: 144 };
      await act(async () =>
        useReaderStore.setState({
          libraryPreferences: {
            papers: { columns: ["authors"], columnWidths },
          },
        }),
      );
      const previous = table();
      expectFit();
      await act(async () => navButton("回收站").click());
      expect.soft(observers.has(previous)).toBe(false);
      space = 1100;
      await act(async () => navButton("全部论文").click());
      expectFit(); // The replacement must be measured before its first resize.
      space = 0;
      await act(async () => observers.get(table())?.());
      space = 1100;
      expectFit(); // A hidden table retains its last usable width.
      for (const next of [740, 1100, 740, 1100]) {
        await act(async () => row(docs[0]!.title).click());
        expect(!!host.querySelector(".paper-detail")).toBe(next === 740);
        space = next;
        await act(async () => observers.get(table())?.());
        expectFit();
      }
      expect(prefs().columnWidths).toEqual({ title, authors: 144 });
      expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
    } finally {
      width.mockRestore();
    }
  },
);

it("drags the detail panel edge and saves the width once released", async () => {
  const rects = fakeWidths({ detail: 360 });
  await act(async () => usePaperUI.setState({ selectedId: "a" }));
  const edge = host.querySelector<HTMLElement>(
    '[aria-label="调整论文详情宽度"]',
  )!;
  await press(edge, "pointerdown", 600);
  await press(edge, "pointermove", 500);
  const sheet = host.querySelector<HTMLElement>(".detail-sheet")!;
  expect(sheet.style.getPropertyValue("--paper-detail-width")).toBe("460px");
  expect(prefs().detailWidth).toBeUndefined();
  await press(edge, "pointerup", 500);
  expect(prefs().detailWidth).toBe(460);
  expect(api.saveLibraryPreferences).toHaveBeenCalled();
  await act(async () =>
    edge.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  expect(prefs().detailWidth).toBe(344);
  rects.mockRestore();
});

it("resizes table columns at their shared boundary", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          sort: "title",
          layout: "table",
          columns: ["authors", "year", "venue", "status"],
        },
      },
    }),
  );
  const rects = fakeWidths({ title: 400, authors: 160, year: 64 });
  const titleEdge = host.querySelector<HTMLElement>(
    '[aria-label="调整标题列宽度"]',
  )!;
  // Widening the title takes the space from the authors column.
  await press(titleEdge, "pointerdown", 400);
  await press(titleEdge, "pointermove", 440);
  expect(
    host.querySelector<HTMLElement>('th[data-column="authors"]')!.style.width,
  ).toBe("120px");
  await press(titleEdge, "pointerup", 440);
  expect(prefs().columnWidths).toEqual({ title: 440, authors: 120 });
  // The final column can be resized without changing the menu column.
  expect(host.querySelector('[aria-label="调整状态列宽度"]')).not.toBeNull();
  await act(async () =>
    host
      .querySelector('[aria-label="调整作者列宽度"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      ),
  );
  expect(prefs().columnWidths).toEqual({ title: 440, authors: 176, year: 48 });
  rects.mockRestore();
});

it.each(["card", "table"] as const)(
  "does not show paused Zotero imports as parsing in %s view",
  async (layout) => {
    jobs = new Map([
      [
        "a",
        {
          documentId: "a",
          enabled: false,
          phase: "learning",
          status: "paused",
          pagesDone: 0,
          pagesTotal: 0,
          translationsDone: 0,
          translationsTotal: 0,
          detail: "翻译未开始",
          updatedAt: "2026-10-10T09:00:00Z",
        },
      ],
    ]);
    await act(async () => {
      useReaderStore.setState({
        libraryPreferences: { mode: "papers", papers: { layout } },
      });
      root.render(<Harness />);
    });
    expect(
      row("Attention Is All You Need").querySelector(".paper-title-processing"),
    ).toBeNull();
    expect(navButton("解析中")).toBeUndefined();
    expect(api.process).not.toHaveBeenCalled();
    // When explicitly started, both the row progress and sidebar return.
    jobs.set("a", { ...jobs.get("a")!, enabled: true, status: "running" });
    await act(async () => root.render(<Harness />));
    expect(row("Attention Is All You Need").textContent).toContain("解析中");
    expect(navButton("解析中")).toBeDefined();
  },
);

it("exports the batch selection through the shared export dialog in pick order", async () => {
  await act(async () => button("批量").click());
  expect(button("导出").disabled).toBe(true);
  await act(async () => usePaperUI.getState().setPicked(["b", "a"]));
  await act(async () => button("导出").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("导出 2 篇文档");
  expect(dialog.textContent).not.toContain("复制 Markdown");
  const toggles = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
  await act(async () =>
    toggles.find((el) => el.textContent === "批注")!.click(),
  );
  await act(async () =>
    toggles.find((el) => el.textContent === "原文")!.click(),
  );
  await act(async () =>
    toggles.find((el) => el.textContent === "导出")!.click(),
  );
  // Papers without annotations are skipped instead of stopping the batch.
  expect(vi.mocked(api.annotations).mock.calls.map(([id]) => id)).toEqual([
    docs[1].id,
    docs[0].id,
  ]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows optional metadata columns and sorts publication dates without inventing missing precision", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [
        paper({
          id: "full",
          title: "Full date",
          tags: ["Security", "A long tag that should truncate"],
          metadata: {
            date: "2024-02-29",
            doi: "10.1000/example",
            arxiv: "2402.12345",
            remark: "<b>核对实验</b>\n保留原始数据",
          },
          percentage: 0.42,
          size: 1048576,
        }),
        paper({ id: "year", title: "Year only", metadata: { date: "2024" } }),
        paper({ id: "empty", title: "Missing date", lastOpenedAt: "" }),
      ],
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          sort: "published",
          columns: [
            "published",
            "tags",
            "progress",
            "doi",
            "arxiv",
            "size",
            "opened",
            "remark",
          ],
          columnWidths: { published: 144 },
        },
      },
    }),
  );
  const full = row("Full date");
  expect(full.querySelector('[data-column="published"]')?.textContent).toBe(
    "2024-02-29",
  );
  expect(
    row("Year only").querySelector('[data-column="published"]')?.textContent,
  ).toBe("2024");
  expect(full.querySelector('[data-column="progress"]')?.textContent).toBe(
    "42%",
  );
  expect(full.querySelector('[data-column="size"]')?.textContent).toBe(
    "1.0 MB",
  );
  expect(full.querySelector('[data-column="doi"]')?.textContent).toBe(
    "10.1000/example",
  );
  expect(full.querySelector('[data-column="arxiv"]')?.textContent).toBe(
    "2402.12345",
  );
  expect(
    full.querySelector(".paper-table-tags")?.getAttribute("title"),
  ).toContain("Security");
  expect(
    row("Missing date").querySelector('[data-column="opened"]')?.textContent,
  ).toBe("未打开");
  const remark = full.querySelector('[data-column="remark"]')!;
  expect(remark.textContent).toBe("<b>核对实验</b>\n保留原始数据");
  expect(remark.querySelector("b")).toBeNull();
  expect(remark.querySelector("span")?.title).toBe(remark.textContent);
  expect(
    row("Missing date").querySelector('[data-column="remark"]')?.textContent,
  ).toBe("—");
  expect(
    host.querySelector('th[data-column="published"]')?.getAttribute("style"),
  ).toContain("144px");
  expect(
    host
      .querySelector('th[data-column="tags"] button')
      ?.getAttribute("aria-label"),
  ).toBe("按标签筛选");
  await act(async () => button("发表日期").click());
  expect(
    [...host.querySelectorAll("tbody [data-paper-id]")].map((el) =>
      el.getAttribute("data-paper-id"),
    ),
  ).toEqual(["year", "full", "empty"]);
  expect(
    host
      .querySelector('th[data-column="published"]')
      ?.getAttribute("aria-sort"),
  ).toBe("ascending");
  expect(api.saveLibraryPreferences).toHaveBeenCalled();
});

it.each(["card", "table"] as const)(
  "shows manual translation after parsing in %s view",
  async (layout) => {
    const job: Processing = {
      documentId: "a",
      enabled: true,
      phase: "learning",
      status: "running",
      pagesDone: 10,
      pagesTotal: 60,
      translationsDone: 0,
      translationsTotal: 1,
      detail: "解析中",
      updatedAt: "2026-10-16T00:00:00Z",
    };
    jobs = new Map([["a", job]]);
    await act(async () => {
      useReaderStore.setState({
        libraryPreferences: { mode: "papers", papers: { layout } },
      });
      root.render(<Harness />);
    });
    expect(row("Attention Is All You Need").textContent).not.toContain("翻译");
    jobs.set("a", {
      ...job,
      enabled: false,
      phase: "translating",
      status: "paused",
      pagesDone: 60,
      manualTranslation: true,
    });
    await act(async () => root.render(<Harness />));
    await languageAnswer();
    const button = translateButton("Attention Is All You Need")!;
    expect(button).toBeDefined();
    await act(async () => button.click());
    expect(api.setAssistance).toHaveBeenCalledWith("a", "start");
    expect(open).not.toHaveBeenCalled();
    expect(button.disabled).toBe(true);
  },
);

const translateButton = (title: string) =>
  Array.from(row(title).querySelectorAll("button")).find(
    (button) => button.textContent === "翻译",
  );
// The language check is debounced before it asks the server.
const languageAnswer = () =>
  act(async () => new Promise((resolve) => setTimeout(resolve, 250)));

it.each(["card", "table"] as const)(
  "hides manual translation for a paper in the first language in %s view",
  async (layout) => {
    vi.mocked(api.documentLanguage).mockImplementation(
      async (_id, language) => ({ sameLanguage: language === "zh" }),
    );
    jobs = new Map<string, Processing>([
      [
        "a",
        {
          documentId: "a",
          enabled: false,
          phase: "translating",
          status: "paused",
          pagesDone: 10,
          pagesTotal: 10,
          translationsDone: 0,
          translationsTotal: 1,
          manualTranslation: true,
          detail: "解析完成，原文与首语言相同，未自动翻译",
          updatedAt: "2026-10-16T00:00:00Z",
        },
      ],
    ]);
    await act(async () => {
      useReaderStore.setState({
        libraryPreferences: { mode: "papers", papers: { layout } },
        theme: { ...useReaderStore.getState().theme, primaryLanguage: "zh" },
      });
      root.render(<Harness />);
    });
    // Nothing flashes before the server answers.
    expect(translateButton("Attention Is All You Need")).toBeUndefined();
    await languageAnswer();
    expect(api.documentLanguage).toHaveBeenLastCalledWith(
      "a",
      "zh",
      expect.anything(),
    );
    expect(translateButton("Attention Is All You Need")).toBeUndefined();
    // Another first language makes the same paper foreign again.
    await act(async () =>
      useReaderStore.setState({
        theme: { ...useReaderStore.getState().theme, primaryLanguage: "en" },
      }),
    );
    await languageAnswer();
    expect(translateButton("Attention Is All You Need")).toBeDefined();
  },
);

it("keeps manual translation when the language check fails", async () => {
  vi.mocked(api.documentLanguage).mockRejectedValue(new Error("offline"));
  jobs = new Map<string, Processing>([
    [
      "a",
      {
        documentId: "a",
        enabled: false,
        phase: "translating",
        status: "paused",
        pagesDone: 10,
        pagesTotal: 10,
        translationsDone: 0,
        translationsTotal: 1,
        manualTranslation: true,
        detail: "解析完成，等待手动翻译",
        updatedAt: "2026-10-16T00:00:00Z",
      },
    ],
  ]);
  await act(async () => {
    useReaderStore.setState({
      libraryPreferences: { mode: "papers", papers: { layout: "table" } },
    });
    root.render(<Harness />);
  });
  await languageAnswer();
  expect(translateButton("Attention Is All You Need")).toBeDefined();
});

it.each(["card", "table"] as const)(
  "combines temporary tags with search in the %s view and clears only tags",
  async (layout) => {
    await act(async () => {
      useReaderStore.setState({
        documents: [
          { ...docs[0], tags: ["RAG", "Agent"] },
          { ...docs[1], tags: ["RAG"] },
        ],
        libraryPreferences: {
          mode: "papers",
          papers: { layout, columns: ["tags"] },
        },
      });
      usePaperUI.getState().setQuery("Attention");
      usePaperUI
        .getState()
        .setTagFilter({ tags: ["rag", "AGENT"], match: "all" });
    });
    expect(row("Attention Is All You Need")).not.toBeNull();
    expect(row("Graph Attention Networks")).toBeNull();
    await act(async () =>
      usePaperUI
        .getState()
        .setTagFilter({ tags: ["rag", "Agent"], match: "any" }),
    );
    expect(row("Graph Attention Networks")).not.toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="清除当前标签条件"]')!
        .click(),
    );
    expect(usePaperUI.getState().tagFilter.tags).toEqual([]);
    expect(usePaperUI.getState().query).toBe("Attention");
    expect(api.update).not.toHaveBeenCalled();
    expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  },
);

it("can recover from an empty tag result using the list reset action", async () => {
  await act(async () =>
    usePaperUI.getState().setTagFilter({ tags: ["missing"], match: "all" }),
  );
  expect(host.textContent).toContain("没有符合条件的论文");
  await act(async () => button("显示全部论文").click());
  expect(usePaperUI.getState().tagFilter.tags).toEqual([]);
  expect(row("Attention Is All You Need")).not.toBeNull();
});

it("selects tags in the popover, switches AND/OR and keeps zero-result selections removable", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [
        { ...docs[0], tags: ["RAG", "Agent"] },
        { ...docs[1], tags: ["rag"] },
        paper({ id: "c", title: "Agent Survey", tags: ["Agent"] }),
      ],
      libraryPreferences: { mode: "papers", papers: { layout: "table" } },
    }),
  );
  expect(
    host.querySelector('.paper-sidebar [aria-label="标签筛选"]'),
  ).toBeNull();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="按标签筛选"]')!.click(),
  );
  const popover = document.querySelector('[data-slot="popover-content"]')!;
  const matchButton = (label: string) =>
    [...popover.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === label,
    )!;
  const tag = (name: string) =>
    popover.querySelector<HTMLButtonElement>(`[aria-label="筛选标签 ${name}"]`)!;
  expect(popover.querySelectorAll('[aria-label="筛选标签 rag"]')).toHaveLength(
    0,
  );
  await act(async () => tag("RAG").click());
  expect(row("Agent Survey")).toBeNull();
  expect(tag("Agent").textContent).toContain("1");
  await act(async () => tag("Agent").click());
  expect(row("Graph Attention Networks")).toBeNull();
  await act(async () => matchButton("任一 OR").click());
  expect(row("Graph Attention Networks")).not.toBeNull();
  expect(row("Agent Survey")).not.toBeNull();
  await act(async () => {
    matchButton("全部 AND").click();
    usePaperUI.getState().setQuery("Graph");
  });
  expect(host.textContent).toContain("没有符合条件的论文");
  expect(tag("Agent").disabled).toBe(false);
  expect(tag("Agent").textContent).toContain("0");
  expect(tag("Agent")).not.toBeNull();
  await act(async () => tag("Agent").click());
  expect(row("Graph Attention Networks")).not.toBeNull();
  expect(usePaperUI.getState().query).toBe("Graph");
  expect(api.update).not.toHaveBeenCalled();
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
});

it("closes the tag popover with its trigger without clearing selected tags", async () => {
  await act(async () => {
    useReaderStore.setState({
      documents: [{ ...docs[0], tags: ["RAG"] }, docs[1]],
      libraryPreferences: { mode: "papers", papers: { layout: "table" } },
    });
    root.render(<Harness navOpen={false} />);
  });
  const trigger = host.querySelector<HTMLButtonElement>(
    '[aria-label="按标签筛选"]',
  )!;
  await act(async () => trigger.click());
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => trigger.click());
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="筛选标签 RAG"]')!
      .click(),
  );
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(usePaperUI.getState().tagFilter.tags).toEqual(["RAG"]);
});

it("clears temporary tags when opening a cited paper for metadata editing", async () => {
  await act(async () => {
    usePaperUI.getState().setTagFilter({ tags: ["missing"], match: "all" });
    usePaperUI.getState().setExporting({ ids: ["b"], title: "Demo" });
  });
  const edit = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === "去补",
  )!;
  expect(edit).toBeDefined();
  await act(async () => edit.click());
  expect(usePaperUI.getState().tagFilter.tags).toEqual([]);
  expect(row("Graph Attention Networks")).not.toBeNull();
  expect(usePaperUI.getState().selectedId).toBe("b");
});

it("does not run paper-list shortcuts from the tag column popover", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], tags: ["RAG"] }, docs[1]],
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["tags"] },
      },
    }),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="按标签筛选"]')!.click(),
  );
  const target = document.querySelector<HTMLButtonElement>(
    '[data-slot="popover-content"] button[aria-pressed]',
  )!;
  await act(async () => target.focus());
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
    );
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  expect(usePaperUI.getState().picking).toBe(false);
  expect(document.activeElement).toBe(target);
  expect(api.update).not.toHaveBeenCalled();
});

it("filters matching row tags across categories and keeps the current search", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [
        { ...docs[0], tags: ["RAG"], folders: ["ML"] },
        { ...docs[1], tags: ["rag"], folders: ["Graphs"] },
        paper({ id: "c", title: "Attention without tags" }),
      ],
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["tags"] },
      },
    }),
  );
  await act(async () => usePaperUI.getState().setQuery("Attention"));
  const tag = row("Attention Is All You Need").querySelector<HTMLButtonElement>(
    '[aria-label="按 AND 筛选标签 RAG"]',
  );
  expect(tag).not.toBeNull();
  await act(async () => tag!.click());
  expect(usePaperUI.getState().tagFilter).toEqual({
    tags: ["RAG"],
    match: "all",
  });
  expect(row("Graph Attention Networks")).not.toBeNull();
  expect(row("Attention without tags")).toBeNull();
  expect(host.querySelector(".paper-detail")).toBeNull();
  await act(async () =>
    row("Graph Attention Networks")
      .querySelector<HTMLButtonElement>('[aria-label="按 AND 筛选标签 rag"]')!
      .click(),
  );
  expect(usePaperUI.getState().tagFilter.tags).toEqual(["RAG"]);
  await act(async () => usePaperUI.getState().setView("folder:ML"));
  expect(row("Graph Attention Networks")).toBeNull();
  await act(async () => usePaperUI.getState().setView("all"));
  expect(row("Graph Attention Networks")).not.toBeNull();
  expect(usePaperUI.getState().query).toBe("Attention");
  expect(api.update).not.toHaveBeenCalled();
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
});

it("adds row tags with AND without opening papers or invoking list shortcuts", async () => {
  await act(async () => {
    useReaderStore.setState({
      documents: [
        { ...docs[0], tags: ["RAG", "Agent"] },
        { ...docs[1], tags: ["RAG"] },
      ],
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["tags"] },
      },
    });
    usePaperUI.getState().setTagFilter({ tags: ["RAG"], match: "any" });
  });
  const tag = row("Attention Is All You Need").querySelector<HTMLButtonElement>(
    '[aria-label="按 AND 筛选标签 Agent"]',
  );
  expect(tag).not.toBeNull();
  expect(tag!.tagName).toBe("BUTTON");
  await act(async () => {
    tag!.focus();
    for (const key of ["Enter", " ", "ArrowDown", "1"])
      tag!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    tag!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
    );
  });
  expect(usePaperUI.getState().selectedId).toBeNull();
  expect(usePaperUI.getState().picking).toBe(false);
  expect(document.activeElement).toBe(tag);
  await act(async () => {
    tag!.click();
    tag!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(usePaperUI.getState().tagFilter).toEqual({
    tags: ["RAG", "Agent"],
    match: "all",
  });
  expect(row("Graph Attention Networks")).toBeNull();
  expect(host.querySelector(".paper-detail")).toBeNull();
  expect(open).not.toHaveBeenCalled();
  expect(api.update).not.toHaveBeenCalled();
});

const dragColumn = async (element: Element, type: string, x = 0, y = 0) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });
  const transfer = {
    setData: vi.fn(),
    setDragImage: vi.fn(),
    effectAllowed: "",
    dropEffect: "",
  };
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  await act(async () => element.dispatchEvent(event));
  return transfer;
};
it.each(["card", "table"] as const)(
  "uses a compact independent drag image in %s view without changing selected paper IDs",
  async (view) => {
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    await act(async () => {
      useReaderStore.getState().setLibraryPreferences({
        mode: "papers",
        papers: { layout: view },
      });
      usePaperUI.setState({ picking: true, picked: new Set(["a", "b"]) });
    });
    const transfer = await dragColumn(row(docs[0].title), "dragstart");
    expect(transfer.setData).toHaveBeenCalledWith(
      "application/x-neoread-papers",
      JSON.stringify(["a", "b"]),
    );
    const [preview, x, y] = transfer.setDragImage.mock.calls[0];
    expect(preview.parentElement).toBe(document.body);
    expect(preview.className).toBe("paper-drag-preview");
    expect(preview.textContent).toBe(`${docs[0].title}2 篇论文`);
    expect(preview.querySelector("button, table, article, [id]")).toBeNull();
    expect([x, y]).toEqual([20, 20]);
    await dragColumn(row(docs[0].title), "dragend");
    expect(preview.isConnected).toBe(false);
  },
);
const headerColumns = () =>
  [...host.querySelectorAll("th[data-column]")].map((el) =>
    el.getAttribute("data-column"),
  );
const columnGrip = (name: string) =>
  host.querySelector<HTMLButtonElement>(
    name === "标签"
      ? '[aria-label="按标签筛选"]'
      : `[aria-label="移动${name}列"]`,
  )!;

const layoutColumnTargets = (scope: ParentNode) => {
  const targets = scope.querySelectorAll<HTMLElement>("th[data-column]");
  targets.forEach((target, index) => {
    const start = index * 100;
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
      left: start,
      top: 0,
      width: 100,
      height: 32,
      right: start + 100,
      bottom: 32,
    } as DOMRect);
  });
};

it("reorders headers, including the title, and keeps the order after reload", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["authors", "year", "tags"],
          columnWidths: { authors: 180 },
        },
      },
    }),
  );
  expect(host.querySelectorAll('th[data-column="title"] button')).toHaveLength(
    1,
  );
  expect(columnGrip("标题").textContent).toBe("标题");
  layoutColumnTargets(host);
  await dragColumn(columnGrip("标签"), "dragstart");
  const title = host.querySelector('th[data-column="title"]')!;
  await dragColumn(title, "dragover", -1);
  const table = title.closest("table")!;
  expect(table.style.getPropertyValue("--column-title")).toBe("100px");
  expect(table.style.getPropertyValue("--column-tags")).toBe("-300px");
  expect(headerColumns()).toEqual(["title", "authors", "year", "tags"]);
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  await dragColumn(
    row("Attention Is All You Need").querySelector('td[data-column="title"]')!,
    "drop",
    -1,
  );
  expect(headerColumns()).toEqual(["tags", "title", "authors", "year"]);
  expect(
    [
      ...row("Attention Is All You Need").querySelectorAll("td[data-column]"),
    ].map((el) => el.getAttribute("data-column")),
  ).toEqual(headerColumns());
  expect(prefs().columnWidths).toEqual({ authors: 180 });
  expect(api.saveLibraryPreferences).toHaveBeenCalledTimes(1);
  const saved = useReaderStore.getState().libraryPreferences;
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    useReaderStore.setState({ libraryPreferences: saved });
    root.render(<Harness />);
  });
  expect(headerColumns()).toEqual(["tags", "title", "authors", "year"]);
});

it("cancels column dragging without saving and supports keyboard moves without sorting", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["authors", "year"] },
      },
    }),
  );
  layoutColumnTargets(host);
  await dragColumn(columnGrip("年份"), "dragstart");
  await dragColumn(
    host.querySelector('th[data-column="title"]')!,
    "dragover",
    -1,
  );
  await dragColumn(columnGrip("年份"), "dragend");
  expect(host.querySelector("[data-column-reordering]")).toBeNull();
  expect(headerColumns()).toEqual(["title", "authors", "year"]);
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  await act(async () =>
    columnGrip("年份").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    ),
  );
  expect(headerColumns()).toEqual(["title", "year", "authors"]);
  expect(prefs().sort).toBeUndefined();
  expect(usePaperUI.getState().selectedId).toBeNull();
  expect(usePaperUI.getState().picking).toBe(false);
});

it.each([
  "th[aria-sort] button span",
  "th[aria-sort] svg",
  "thead th:last-child",
])(
  "toggles columns from %s without sorting or dismissing the menu",
  async (selector) => {
    await act(async () =>
      savePaperPreferences((p) => ({
        ...p,
        layout: "table",
        columns: ["year"],
      })),
    );
    await act(async () => {
      usePaperUI.getState().select("a");
      host
        .querySelector(selector)!
        .dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
          }),
        );
    });
    const option = (name: string) =>
      [
        ...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
      ].find((item) => item.textContent === name)!;
    expect(option("标题").getAttribute("aria-checked")).toBe("true");
    expect(option("作者").getAttribute("aria-checked")).toBe("false");
    await act(async () => option("标题").click());
    expect(headerColumns()).toEqual(["year"]);
    expect(option("标题").getAttribute("aria-checked")).toBe("false");
    await act(async () => option("作者").click());
    expect(headerColumns()).toEqual(["year", "authors"]);
    expect(prefs()).toMatchObject({ showTitle: false, sort: "title" });
    expect(prefs().sortReverse).toBeFalsy();
    expect(usePaperUI.getState().selectedId).toBe("a");
  },
);

it("preserves column positions when hiding before the first reorder", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["authors", "year", "tags"] },
      },
    }),
  );
  await act(async () =>
    savePaperPreferences((p) => showColumn(p, "authors", false)),
  );
  expect(headerColumns()).toEqual(["title", "year", "tags"]);
  expect(prefs().columnOrder?.slice(0, 4)).toEqual([
    "title",
    "authors",
    "year",
    "tags",
  ]);
  await act(async () =>
    savePaperPreferences((p) => showColumn(p, "authors", true)),
  );
  expect(headerColumns()).toEqual(["title", "authors", "year", "tags"]);
});

it("does not save when a live drag returns to its original slot", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["authors", "year"] },
      },
    }),
  );
  layoutColumnTargets(host);
  const title = host.querySelector('th[data-column="title"]')!;
  const year = host.querySelector('th[data-column="year"]')!;
  await dragColumn(columnGrip("年份"), "dragstart", 210);
  await dragColumn(title, "dragover", 10);
  expect(title.closest("table")!.style.getPropertyValue("--column-title")).toBe(
    "100px",
  );
  await dragColumn(year, "dragover", 210);
  expect(title.closest("table")!.style.getPropertyValue("--column-title")).toBe(
    "0px",
  );
  await dragColumn(year, "drop", 210);
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(headerColumns()).toEqual(["title", "authors", "year"]);
});

it("removes live drag styles on unmount without saving", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["authors", "year"] },
      },
    }),
  );
  layoutColumnTargets(host);
  await dragColumn(columnGrip("年份"), "dragstart");
  await dragColumn(
    host.querySelector('th[data-column="title"]')!,
    "dragover",
    -1,
  );
  expect(document.head.textContent).toContain("data-column-reordering");
  await act(async () => root.render(null));
  expect(document.head.textContent).not.toContain("data-column-reordering");
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
});

it.each([
  ["title", "authors", "year"],
  ["authors", "title", "year"],
  ["authors", "year", "title"],
])(
  "resizes and persists the title at any position: %s, %s, %s",
  async (...columnOrder) => {
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: {
            layout: "table",
            columns: ["authors", "year"],
            columnWidths: { title: 400 },
            columnOrder: columnOrder as ("title" | "authors" | "year")[],
          },
        },
      }),
    );
    const rects = fakeWidths({
      title: 400,
      authors: 160,
      year: 64,
      filler: 100,
    });
    try {
      const edge = host.querySelector<HTMLElement>(
        '[aria-label="调整标题列宽度"]',
      );
      expect(edge).not.toBeNull();
      await press(edge!, "pointerdown", 400);
      await press(edge!, "pointermove", 416);
      expect(
        host.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
      ).toBe("416px");
      expect(
        host.querySelector<HTMLTableElement>(".paper-table table")!.style.width,
      ).toBe("100%");
      expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
      await press(edge!, "pointerup", 416);
      expect(prefs().columnWidths).toHaveProperty("title", 416);
      const saved = useReaderStore.getState().libraryPreferences;
      await act(async () =>
        useReaderStore.setState({
          libraryPreferences: {
            ...saved,
            papers: { ...saved.papers, layout: "card" },
          },
        }),
      );
      await act(async () =>
        useReaderStore.setState({ libraryPreferences: saved }),
      );
      expect(
        host.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
      ).toBe("416px");
    } finally {
      rects.mockRestore();
    }
  },
);

it("hides and restores the title without losing order or width", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["authors", "year"],
          columnOrder: ["authors", "title", "year"],
          columnWidths: { title: 360 },
        },
      },
    }),
  );
  await act(async () =>
    savePaperPreferences((p) => showColumn(p, "title", false)),
  );
  expect(host.querySelector('th[data-column="title"]')).toBeNull();
  expect(
    row("Attention Is All You Need").querySelector('td[data-column="title"]'),
  ).toBeNull();
  expect(headerColumns()).toEqual(["authors", "year"]);
  const saved = useReaderStore.getState().libraryPreferences;
  await act(async () =>
    useReaderStore.setState({ libraryPreferences: structuredClone(saved) }),
  );
  expect(headerColumns()).toEqual(["authors", "year"]);
  await act(async () =>
    savePaperPreferences((p) => showColumn(p, "title", true)),
  );
  expect(headerColumns()).toEqual(["authors", "title", "year"]);
  expect(
    host.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
  ).toBe("360px");
  expect(
    row("Attention Is All You Need").querySelector('td[data-column="title"]')
      ?.textContent,
  ).toContain("Attention Is All You Need");
});

it("shows the paper translation in the title column and on cards, not in other columns", async () => {
  const translatedTitle = "注意力就是你所需要的一切";
  await act(async () =>
    useReaderStore.setState({
      documents: [
        { ...docs[0], metadata: { ...docs[0].metadata, translatedTitle } },
        docs[1],
      ],
      libraryPreferences: { mode: "papers", showBilingualTitles: true },
    }),
  );
  const cell = host.querySelector(
    'tr[data-paper-id="a"] td[data-column="title"]',
  );
  expect(cell?.textContent).toContain(docs[0].title);
  expect(cell?.textContent).toContain(translatedTitle);

  await act(async () =>
    savePaperPreferences((prefs) => showColumn(prefs, "title", false)),
  );
  expect(
    host.querySelector('tr[data-paper-id="a"]')?.textContent,
  ).not.toContain(translatedTitle);

  await act(async () =>
    savePaperPreferences((prefs) => ({ ...prefs, layout: "card" })),
  );
  const card = host.querySelector('article[data-paper-id="a"]');
  expect(card?.textContent).toContain(translatedTitle);
  expect(card?.querySelector(".cover-title")?.textContent).toBe(docs[0].title);
});

it("stops the final metadata boundary when there is no spare space", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["authors", "year"] },
      },
    }),
  );
  const rects = fakeWidths({ title: 400, authors: 160, year: 64 });
  try {
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整年份列宽度"]',
    )!;
    await press(edge, "pointerdown", 624);
    await press(edge, "pointermove", 664);
    expect(
      host.querySelector<HTMLTableElement>(".paper-table table")!.style.width,
    ).toBe("100%");
    expect(
      host.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
    ).toBe("400px");
    await press(edge, "pointerup", 664);
    expect(prefs().columnWidths).toEqual({ title: 400, year: 64 });
  } finally {
    rects.mockRestore();
  }
});

const supplement = {
  id: "supp",
  documentId: "a",
  kind: "file" as const,
  title: "Supplementary material",
  filename: "supplement.pdf",
  mediaType: "application/pdf",
  size: 2000,
  url: "",
  createdAt: "2026-10-23T00:00:00Z",
};
it("expands child attachments in the table without adding paper selections", async () => {
  vi.mocked(api.paperAttachments).mockResolvedValue([supplement]);
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], attachmentCount: 1 }, docs[1]],
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "card" },
      },
    }),
  );
  // Cards keep attachments in the detail panel instead of inline rows.
  expect(
    host.querySelector('[aria-label="展开 Attention Is All You Need 的附件"]'),
  ).toBeNull();
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table" },
      },
    }),
  );
  await act(async () =>
    button("展开 Attention Is All You Need 的附件").click(),
  );
  expect(host.querySelectorAll("[data-paper-id]")).toHaveLength(2);
  expect(host.querySelectorAll("[data-attachment-row]")).toHaveLength(2);
  const child = host.querySelector<HTMLElement>(
    '[data-attachment-row="supp"]',
  )!;
  await act(async () => child.click());
  await waitOutDoubleClick();
  expect(host.querySelector('[aria-label="附件详情"]')?.textContent).toContain(
    "supplement.pdf",
  );
  expect(usePaperUI.getState().picked.size).toBe(0);
  await act(async () =>
    child.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(useAttachments.getState().preview?.item.id).toBe("supp");
  await act(async () => useAttachments.setState({ preview: null }));
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table" },
      },
    }),
  );
  for (const configuration of [
    {},
    { columnWidths: { title: 360 } },
    { showTitle: false },
  ]) {
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: { sort: "title", layout: "table", ...configuration },
        },
      }),
    );
    const table = host.querySelector<HTMLTableElement>(".paper-table table")!;
    const columnCount = table.querySelectorAll("thead th").length;
    for (const cell of table.querySelectorAll<HTMLTableCellElement>(
      "tr[data-attachment-row] td[colspan]",
    )) {
      expect(cell.colSpan).toBe(columnCount);
    }
    expect(table.querySelectorAll("tr[data-attachment-row]")).toHaveLength(2);
  }
});
it("expands and collapses attachment children with the keyboard", async () => {
  vi.mocked(api.paperAttachments).mockResolvedValue([supplement]);
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], attachmentCount: 1 }, docs[1]],
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table" },
      },
    }),
  );
  await act(async () =>
    row(docs[0].title).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  const child = host.querySelector<HTMLElement>(
    '[data-attachment-row="supp"]',
  )!;
  expect(child).not.toBeNull();
  await act(async () => {
    child.focus();
    child.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
  });
  expect(host.querySelector("[data-attachment-row]")).toBeNull();
  expect(document.activeElement).toBe(row(docs[0].title));
});

it("removes an attachment from the detail menu without dismissing the paper", async () => {
  vi.mocked(api.paperAttachments).mockResolvedValue([supplement]);
  await act(async () => usePaperUI.setState({ selectedId: "a" }));
  await act(async () => button("附件菜单 Supplementary material").click());
  const item = menuItem("移除附件…");
  // Native pointerdown precedes the menu click, including clicks on its icon.
  await press(item.querySelector("svg")!, "pointerdown");
  expect(usePaperUI.getState().selectedId).toBe("a");
  await act(async () => item.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog).not.toBeNull();
  await press(
    dialog.querySelector('[data-slot="alert-dialog-description"]')!,
    "pointerdown",
  );
  expect(usePaperUI.getState().selectedId).toBe("a");
  const confirm = [
    ...dialog.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent === "移除附件")!;
  await press(confirm, "pointerdown");
  await act(async () => confirm.click());
  expect(api.removePaperAttachment).toHaveBeenCalledExactlyOnceWith(
    "a",
    "supp",
  );
  expect(useAttachments.getState().items.a).toEqual([]);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(usePaperUI.getState().selectedId).toBe("a");
  expect(host.querySelector(".paper-detail")).not.toBeNull();
});

it("opens attachment rename and removal from the child context menu", async () => {
  vi.mocked(api.paperAttachments).mockResolvedValue([supplement]);
  await act(async () =>
    useReaderStore.setState({
      documents: [{ ...docs[0], attachmentCount: 1 }, docs[1]],
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table" },
      },
    }),
  );
  await act(async () =>
    button("展开 Attention Is All You Need 的附件").click(),
  );
  const child = host.querySelector<HTMLElement>(
    '[data-attachment-row="supp"]',
  )!;
  const context = async () =>
    act(async () =>
      child.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      ),
    );
  await context();
  await act(async () => menuItem("重命名").click());
  expect(
    document.querySelector('[role="dialog"]:not(.detail-sheet)')?.textContent,
  ).toContain("重命名附件");
  await act(async () =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="dialog"]:not(.detail-sheet) button',
      ),
    ]
      .find((b) => b.textContent === "Close")!
      .click(),
  );
  await context();
  await act(async () => menuItem("移除附件…").click());
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "Supplementary material",
  );
});

it.each(["table"] as const)(
  "accepts direct file drops on expanded parent and child rows in %s layout",
  async (layout) => {
    const upload = vi
      .spyOn(attachments, "uploadAttachments")
      .mockResolvedValue();
    const file = new File(["supplement"], "new-supplement.pdf");
    vi.mocked(api.paperAttachments).mockResolvedValue([supplement]);
    try {
      await act(async () =>
        useReaderStore.setState({
          documents: [{ ...docs[0], attachmentCount: 1 }, docs[1]],
          libraryPreferences: {
            mode: "papers",
            papers: { layout, sort: "title" },
          },
        }),
      );
      await act(async () =>
        button("展开 Attention Is All You Need 的附件").click(),
      );
      const targets = [
        row(docs[0].title),
        host.querySelector<HTMLElement>('[data-attachment-row="primary"]')!,
        host.querySelector<HTMLElement>('[data-attachment-row="supp"]')!,
      ];
      const bubbled = vi.fn();
      document.body.addEventListener("drop", bubbled);
      for (const target of targets) {
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", {
          value: { types: ["Files"], files: [file] },
        });
        await act(async () => target.dispatchEvent(event));
      }
      expect(upload).toHaveBeenCalledTimes(3);
      expect(upload).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "a" }),
        [file],
      );
      expect(bubbled).not.toHaveBeenCalled();
      document.body.removeEventListener("drop", bubbled);
    } finally {
      upload.mockRestore();
    }
  },
);

it("requires dwell after the final attachment and visible expansion disappear", async () => {
  const upload = vi.spyOn(attachments, "uploadAttachments").mockResolvedValue();
  try {
    await act(async () =>
      useAttachments.setState({ expanded: new Set(["a"]), items: { a: [] } }),
    );
    expect(host.querySelector("[data-attachment-row]")).toBeNull();
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files: [new File(["a"], "file.pdf")] },
    });
    await act(async () => row(docs[0].title).dispatchEvent(event));
    expect(upload).not.toHaveBeenCalled();
  } finally {
    upload.mockRestore();
  }
});

it("keeps the default title flexible until a final-column shrink saves its width", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { layout: "table", columns: ["year"] },
      },
    }),
  );
  const table = host.querySelector<HTMLTableElement>(".paper-table table")!;
  expect(table.querySelector("th[aria-hidden=true]")).toBeNull();
  expect(
    table.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
  ).toBe("");
  const rects = fakeWidths({ title: 400, year: 64 });
  try {
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整年份列宽度"]',
    )!;
    await press(edge, "pointerdown", 464);
    await press(edge, "pointermove", 448);
    expect(table.querySelector("th[aria-hidden=true]")).not.toBeNull();
    expect(
      table.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
    ).toBe("400px");
    expect(
      table.querySelector<HTMLElement>('th[data-column="year"]')!.style.width,
    ).toBe("48px");
    expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
    await press(edge, "pointerup", 448);
    expect(prefs().columnWidths).toEqual({ title: 400, year: 48 });
    expect(table.querySelector("th[aria-hidden=true]")).not.toBeNull();
  } finally {
    rects.mockRestore();
  }
});

it("keeps resizing after hiding the last column and persists the expanded width", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["authors", "year"],
          columnWidths: { title: 496, authors: 48 },
        },
      },
    }),
  );
  await act(async () =>
    savePaperPreferences((p) => showColumn(p, "year", false)),
  );
  expect(headerColumns()).toEqual(["title", "authors"]);
  expect(host.querySelector('td[data-column="year"]')).toBeNull();
  vi.mocked(api.saveLibraryPreferences).mockClear();
  const rects = fakeWidths({ title: 496, authors: 48, filler: 300 });
  try {
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整标题列宽度"]',
    )!;
    const table = host.querySelector<HTMLTableElement>(".paper-table table")!;
    await press(edge, "pointerdown", 496);
    for (const [dx, title, authors] of [
      [64, 560, 48],
      [800, 796, 48],
      [784, 780, 64],
    ]) {
      await press(edge, "pointermove", 496 + dx);
      expect(
        table.querySelector<HTMLElement>('th[data-column="title"]')!.style
          .width,
      ).toBe(`${title}px`);
      expect(
        table.querySelector<HTMLElement>('th[data-column="authors"]')!.style
          .width,
      ).toBe(`${authors}px`);
      expect(table.style.width).toBe("100%");
    }
    expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
    await press(edge, "pointerup", 1280);
    expect(prefs().columnWidths).toEqual({ title: 780, authors: 64 });
    const saved = structuredClone(useReaderStore.getState().libraryPreferences);
    await act(async () =>
      useReaderStore.setState({ libraryPreferences: saved }),
    );
    expect(
      table.querySelector<HTMLElement>('th[data-column="title"]')!.style.width,
    ).toBe("780px");
  } finally {
    rects.mockRestore();
  }
});

it("compresses visible columns in order when dragging the second boundary", async () => {
  const widths = { title: 400, authors: 160, year: 64, status: 72, venue: 150 };
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["authors", "year", "status", "venue"],
          columnOrder: ["title", "authors", "year", "status", "venue"],
          columnWidths: widths,
        },
      },
    }),
  );
  const rects = fakeWidths({ ...widths, filler: 80 });
  try {
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整作者列宽度"]',
    )!;
    await press(edge, "pointerdown", 560);
    for (const [dx, year, status, venue] of [
      [10, 54, 72, 150],
      [30, 48, 58, 150],
      [60, 48, 48, 130],
      [200, 48, 48, 48],
      [500, 48, 48, 48],
    ]) {
      await press(edge, "pointermove", 560 + dx);
      for (const [column, width] of Object.entries({
        title: 400,
        authors: 160 + Math.min(dx, 222),
        year,
        status,
        venue,
      })) {
        expect(
          host.querySelector<HTMLElement>(`th[data-column="${column}"]`)!.style
            .width,
        ).toBe(`${width}px`);
      }
    }
    expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
    await press(edge, "pointerup", 1060);
    expect(prefs().columnWidths).toEqual({
      ...widths,
      authors: 382,
      year: 48,
      status: 48,
      venue: 48,
    });
  } finally {
    rects.mockRestore();
  }
});

it.each(["ArrowRight", "ArrowLeft"])(
  "uses sequential compression for keyboard resizing with %s",
  async (key) => {
    const widths =
      key === "ArrowRight"
        ? { title: 400, authors: 160, year: 48, status: 56, venue: 150 }
        : { title: 200, authors: 48, year: 48, status: 64, venue: 80 };
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: {
            layout: "table",
            columns: ["authors", "year", "status", "venue"],
            columnOrder: ["title", "authors", "year", "status", "venue"],
            columnWidths: widths,
          },
        },
      }),
    );
    const rects = fakeWidths(widths);
    try {
      await act(async () =>
        host
          .querySelector(
            key === "ArrowRight"
              ? '[aria-label="调整作者列宽度"]'
              : '[aria-label="调整年份列宽度"]',
          )!
          .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
      );
      expect(prefs().columnWidths).toEqual(
        key === "ArrowRight"
          ? { ...widths, authors: 176, status: 48, venue: 142 }
          : { ...widths, title: 184, status: 80 },
      );
    } finally {
      rects.mockRestore();
    }
  },
);

it("compresses columns to the left in nearest-first order and stops at their minimums", async () => {
  const widths = { title: 200, authors: 80, year: 64, status: 64, venue: 80 };
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["authors", "year", "status", "venue"],
          columnOrder: ["title", "authors", "year", "status", "venue"],
          columnWidths: widths,
        },
      },
    }),
  );
  const rects = fakeWidths({ ...widths, filler: 80 });
  try {
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整状态列宽度"]',
    )!;
    await press(edge, "pointerdown", 408);
    for (const [dx, title, authors, year, status, venue] of [
      [-8, 200, 80, 64, 56, 88],
      [-24, 200, 80, 56, 48, 104],
      [-48, 200, 64, 48, 48, 128],
      [-80, 184, 48, 48, 48, 160],
      [-999, 160, 48, 48, 48, 184],
    ]) {
      await press(edge, "pointermove", 408 + dx);
      for (const [column, width] of Object.entries({
        title,
        authors,
        year,
        status,
        venue,
      })) {
        expect(
          host.querySelector<HTMLElement>(`th[data-column="${column}"]`)!.style
            .width,
        ).toBe(`${width}px`);
      }
    }
    expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
    await press(edge, "pointerup", -591);
    expect(prefs().columnWidths).toEqual({
      title: 160,
      authors: 48,
      year: 48,
      status: 48,
      venue: 184,
    });
  } finally {
    rects.mockRestore();
  }
});

it.each(["right", "left"])(
  "keeps displaced columns in place when reversing a %s drag",
  async (direction) => {
    const widths = { title: 200, authors: 80, year: 64, status: 64, venue: 80 };
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: {
            layout: "table",
            columns: ["authors", "year", "status", "venue"],
            columnOrder: ["title", "authors", "year", "status", "venue"],
            columnWidths: widths,
          },
        },
      }),
    );
    const rects = fakeWidths(widths);
    try {
      const edge = host.querySelector<HTMLElement>(
        direction === "right"
          ? '[aria-label="调整作者列宽度"]'
          : '[aria-label="调整状态列宽度"]',
      )!;
      const sign = direction === "right" ? 1 : -1;
      await press(edge, "pointerdown", 400);
      await press(edge, "pointermove", 400 + sign * 32);
      await press(edge, "pointermove", 400 + sign * 24);
      const expected =
        direction === "right"
          ? { ...widths, authors: 104, year: 56, status: 48 }
          : { ...widths, year: 48, status: 56, venue: 104 };
      for (const [column, width] of Object.entries(expected)) {
        expect(
          host.querySelector<HTMLElement>(`th[data-column="${column}"]`)!.style
            .width,
        ).toBe(`${width}px`);
      }
      await press(edge, "pointerup", 400 + sign * 24);
      expect(prefs().columnWidths).toEqual(expected);
    } finally {
      rects.mockRestore();
    }
  },
);

it("accounts for consumed and released spare space across repeated drag reversals", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          layout: "table",
          columns: ["authors"],
          columnWidths: { title: 400, authors: 160 },
        },
      },
    }),
  );
  const rects = fakeWidths({ title: 400, authors: 160, filler: 80 });
  try {
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整作者列宽度"]',
    )!;
    await press(edge, "pointerdown", 560);
    for (const [dx, width] of [
      [60, 220],
      [100, 240],
      [84, 224],
      [100, 240],
      [200, 240],
    ]) {
      await press(edge, "pointermove", 560 + dx);
      expect(
        host.querySelector<HTMLElement>('th[data-column="authors"]')!.style
          .width,
      ).toBe(`${width}px`);
    }
    await press(edge, "pointerup", 760);
    expect(prefs().columnWidths).toEqual({ title: 400, authors: 240 });
  } finally {
    rects.mockRestore();
  }
});

it("uses measured header minimums for pointer and keyboard resizing", async () => {
  const measuredWidths = {
    title: 200,
    authors: 160,
    year: 100,
    "minimum:title": 42,
    "minimum:authors": 76,
    "minimum:year": 68,
  };
  const rects = fakeWidths(measuredWidths);
  try {
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: {
            layout: "table",
            columns: ["authors", "year"],
            columnWidths: { title: 200, authors: 160, year: 100 },
          },
        },
      }),
    );
    const edge = host.querySelector<HTMLElement>(
      '[aria-label="调整标题列宽度"]',
    )!;
    await press(edge, "pointerdown", 200);
    await press(edge, "pointermove", 1000);
    await press(edge, "pointerup", 1000);
    expect(prefs().columnWidths).toEqual({ title: 316, authors: 76, year: 68 });
    Object.assign(measuredWidths, prefs().columnWidths);
    await act(async () =>
      edge.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowLeft",
          bubbles: true,
        }),
      ),
    );
    expect(prefs().columnWidths).toEqual({
      title: 300,
      authors: 92,
      year: 68,
    });
  } finally {
    rects.mockRestore();
  }
});

it("fits saved narrow widths to the complete header without overwriting preferences", async () => {
  const rects = fakeWidths({ "minimum:authors": 92, "minimum:title": 42 });
  try {
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          mode: "papers",
          papers: {
            layout: "table",
            columns: ["authors"],
            columnWidths: { title: 42, authors: 48 },
          },
        },
      }),
    );
    const heading = host.querySelector<HTMLElement>(
      'th[data-column="authors"]',
    )!;
    expect(heading.style.width).toBe("92px");
    expect(heading.querySelector(".truncate")).toBeNull();
    expect(prefs().columnWidths?.authors).toBe(48);
  } finally {
    rects.mockRestore();
  }
});

it("opens picked papers together in document tabs and exits batch mode", async () => {
  await act(async () =>
    usePaperUI.getState().startPicking(docs.slice(0, 2).map((doc) => doc.id)),
  );
  await act(async () => button("打开").click());
  expect(openMany).toHaveBeenCalledOnce();
  expect(
    openMany.mock.calls[0][0].map((doc: Document) => doc.id).sort(),
  ).toEqual(
    docs
      .slice(0, 2)
      .map((doc) => doc.id)
      .sort(),
  );
  expect(usePaperUI.getState().picking).toBe(false);
});

it.each(["table", "card"] as const)(
  "keeps %s keyboard neighbors and selection across unmounted papers",
  async (layout) => {
    const documents = Array.from({ length: 250 }, (_, i) => {
      const id = String(i).padStart(3, "0");
      return paper({ id, title: id });
    });
    await act(async () => {
      useReaderStore.setState({
        documents,
        libraryPreferences: {
          mode: "papers",
          papers: { layout, sort: "title" },
        },
      });
    });
    expect(row("125")).toBeNull();
    expect(
      row("249").getAttribute(
        layout === "table" ? "aria-rowindex" : "aria-posinset",
      ),
    ).toBe(layout === "table" ? "251" : "250");
    await act(async () => row("249").focus());
    await act(async () => {
      row("249").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(row("248"));
    expect(usePaperUI.getState().selectedId).toBe("248");
    for (const [id, shiftKey] of [
      ["000", false],
      ["249", true],
    ] as const) {
      await act(async () => {
        row(id).dispatchEvent(
          new MouseEvent("click", { bubbles: true, ctrlKey: true, shiftKey }),
        );
      });
    }
    expect(usePaperUI.getState().picked.size).toBe(250);
    await act(async () =>
      host
        .querySelector<HTMLElement>('.paper-batch-bar [role="checkbox"]')!
        .click(),
    );
    expect(usePaperUI.getState().picked.size).toBe(0);
    await act(async () => {
      row("000").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(usePaperUI.getState().picked.has("125")).toBe(true);
    await act(async () => usePaperUI.getState().setQuery("125"));
    expect(row("125").dataset.picked).toBe("true");
    expect(row("249")).toBeNull();
  },
);

const rowOptions = ["showAuthors", "showTitle"] as const;
it.each(rowOptions)("remeasures rows when disabling %s", async (option) => {
  const pane = host.querySelector<HTMLElement>(".paper-list-pane")!;
  Object.defineProperty(pane, "clientHeight", { value: 200 });
  const bounds = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      if (this.matches("tbody"))
        return new DOMRect(0, -pane.scrollTop, 500, 10040);
      return new DOMRect(
        0,
        0,
        500,
        this.getAttribute("data-paper-index") === "6" &&
          this.querySelector(".paper-row-byline")
          ? 80
          : 40,
      );
    });
  try {
    const documents = Array.from({ length: 250 }, (_, index) => {
      const id = String(index).padStart(3, "0");
      return paper({ id, title: id, author: index === 6 ? "Bench" : "" });
    });
    await act(async () => useReaderStore.setState({ documents }));
    await act(async () => row("002").focus());
    await act(async () => {
      pane.scrollTop = 5040;
      pane.dispatchEvent(new Event("scroll"));
    });
    expect(document.activeElement).toBe(row("002"));
    expect(row("006")).toBeNull();
    expect(row("125")).not.toBeNull();
    const gap = row("003").nextElementSibling;
    const next = Number(
      gap?.nextElementSibling?.getAttribute("data-paper-index"),
    );
    expect(gap?.getAttribute("style")).toContain(
      `height: ${(next - 4) * 40 + 40}px`,
    );
    const { libraryPreferences } = useReaderStore.getState();
    await act(async () =>
      useReaderStore.setState({
        libraryPreferences: {
          ...libraryPreferences,
          papers: { ...libraryPreferences.papers, [option]: false },
        },
      }),
    );
    expect(row("006")).toBeNull();
    expect(row("003").nextElementSibling?.getAttribute("style")).toContain(
      `height: ${(next - 4) * 40}px`,
    );
    expect(document.activeElement).toBe(row("002"));
  } finally {
    bounds.mockRestore();
  }
});

it("keeps the focused paper when passing the window threshold in either direction", async () => {
  const documents = Array.from({ length: 101 }, (_, i) => {
    const id = String(i).padStart(3, "0");
    return paper({ id, title: id });
  });
  const small = documents.slice(0, 100);
  await act(async () => useReaderStore.setState({ documents: small }));
  const focused = row("060");
  await act(async () => focused.focus());
  for (const next of [documents, small]) {
    await act(async () => useReaderStore.setState({ documents: next }));
    expect(document.activeElement).toBe(focused);
  }
});

it("counts expanded attachment rows even after the parent scrolls out of the window", async () => {
  vi.mocked(api.paperAttachments).mockResolvedValue([supplement]);
  const documents = Array.from({ length: 150 }, (_, i) => {
    const id = String(i).padStart(3, "0");
    return paper({ id, title: id, attachmentCount: i === 1 ? 1 : 0 });
  });
  const pane = host.querySelector<HTMLElement>(".paper-list-pane")!;
  Object.defineProperty(pane, "clientHeight", { value: 200 });
  const bounds = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      if (this.matches("tbody"))
        return new DOMRect(0, -pane.scrollTop, 500, 6080);
      let top = -pane.scrollTop;
      for (
        let prev = this.previousElementSibling;
        prev;
        prev = prev.previousElementSibling
      ) {
        top +=
          prev instanceof HTMLElement && prev.matches("[aria-hidden]")
            ? parseFloat(prev.style.height)
            : 40;
      }
      return new DOMRect(0, this.matches("tr") ? top : 0, 500, 40);
    });
  try {
    await act(async () => useReaderStore.setState({ documents }));
    await act(async () => button("展开 001 的附件").click());
    expect(
      Array.from(host.querySelectorAll("tbody tr"))
        .slice(0, 5)
        .map((el) => el.getAttribute("aria-rowindex")),
    ).toEqual(["2", "3", "4", "5", "6"]);
    await act(async () => {
      pane.scrollTop = 4080;
      pane.dispatchEvent(new Event("scroll"));
    });
    expect(row("001")).toBeNull();
    expect(row("100").getBoundingClientRect().top).toBe(0);
    expect(row("149").getAttribute("aria-rowindex")).toBe("153");
    expect(host.querySelector("table")?.getAttribute("aria-rowcount")).toBe(
      "153",
    );
    await act(async () => usePaperUI.getState().startPicking());
    expect(row("149").getAttribute("aria-rowindex")).toBe("151");
    expect(pane.scrollTop).toBe(4000);
    expect(row("100").getBoundingClientRect().top).toBe(0);
  } finally {
    bounds.mockRestore();
  }
});

it.each([13, 45, 205])("restores a %i px paper inset", async (inset) => {
  const height = (el: Element) => {
    const id = el.getAttribute("data-paper-id");
    return id === "100" ? 240 : id === "006" ? 80 : 40;
  };
  const pane = host.querySelector<HTMLElement>(".paper-list-pane")!;
  Object.defineProperty(pane, "clientHeight", { value: 200 });
  const bounds = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      if (this.matches("tbody,.paper-grid"))
        return new DOMRect(0, -pane.scrollTop, 500, 9000);
      if (!this.matches("[data-paper-id]")) return new DOMRect(0, 0, 500, 200);
      let top = -pane.scrollTop;
      for (
        let prev = this.previousElementSibling;
        prev;
        prev = prev.previousElementSibling
      ) {
        top +=
          prev instanceof HTMLElement && prev.matches("[aria-hidden]")
            ? parseFloat(prev.style.height)
            : height(prev);
      }
      return new DOMRect(0, top, 500, height(this));
    });
  try {
    const documents = Array.from({ length: 200 }, (_, i) => {
      const id = String(i).padStart(3, "0");
      return paper({ id, title: id });
    });
    await act(async () => useReaderStore.setState({ documents }));
    await act(async () => {
      pane.scrollTop = 4053;
      pane.dispatchEvent(new Event("scroll"));
    });
    // Re-measure with the tall paper mounted, then scroll inside it.
    await act(async () =>
      useReaderStore.setState({ documents: [...documents] }),
    );
    await act(async () => {
      pane.scrollTop += inset - 13;
      pane.dispatchEvent(new Event("scroll"));
    });
    expect(row("100").getBoundingClientRect().top).toBe(-inset);
    for (const layout of ["card", "table"] as const) {
      await act(async () =>
        useReaderStore.setState({
          libraryPreferences: {
            mode: "papers",
            papers: { sort: "title", layout },
          },
        }),
      );
    }
    expect(row("100").getBoundingClientRect().top).toBe(-inset);
    await act(async () =>
      useReaderStore.setState({ documents: documents.slice(1) }),
    );
    expect(row("100").getBoundingClientRect().top).toBe(-inset);
    await act(async () => {
      pane.scrollTop -= inset - 13;
      pane.dispatchEvent(new Event("scroll"));
    });
    await act(async () =>
      useReaderStore.setState({
        documents: documents.slice(1).filter((doc) => doc.id !== "100"),
      }),
    );
    expect(row("101").getBoundingClientRect().top).toBe(-13);
    await act(async () => usePaperUI.getState().setQuery("041"));
    expect(pane.scrollTop).toBe(0);
  } finally {
    bounds.mockRestore();
  }
});

it("defaults to the table when no layout is saved", () => {
  expect(host.querySelectorAll(".paper-table-row")).toHaveLength(2);
  expect(button("表格").getAttribute("aria-selected")).toBe("true");
});

it("shows papers as cover cards and author lines that follow the setting", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "card" },
      },
    }),
  );
  expect(host.querySelectorAll(".paper-card")).toHaveLength(2);
  const card = host.querySelector<HTMLElement>('[data-paper-id="a"]')!;
  expect(card.querySelector(".paper-card-cover img")).not.toBeNull();
  expect(card.querySelector(".paper-row-byline")?.textContent).toBe(
    "Ashish Vaswani",
  );
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table", columns: ["year"] },
      },
    }),
  );
  const row = () => host.querySelector<HTMLElement>('[data-paper-id="a"]')!;
  expect(row().querySelector(".paper-row-byline")?.textContent).toBe(
    "Ashish Vaswani",
  );
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table" },
      },
    }),
  );
  expect(row().querySelector(".paper-row-byline")?.textContent).toBe(
    "Ashish Vaswani",
  );
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: {
          sort: "title",
          layout: "table",
          columns: ["year"],
          showAuthors: false,
        },
      },
    }),
  );
  expect(row().querySelector(".paper-row-byline")).toBeNull();
});

it("resizes paper cards with Cmd and the wheel or plus and minus keys", async () => {
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "card" },
      },
    }),
  );
  const scale = () =>
    useReaderStore.getState().libraryPreferences.papers?.cardScale;
  const pane = host.querySelector<HTMLElement>(".paper-list-pane")!;
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "=", metaKey: true }),
    ),
  );
  expect(scale()).toBe(1.15);
  expect(pane.style.getPropertyValue("--card-scale")).toBe("1.15");
  await act(async () =>
    pane.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: 60,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(scale()).toBe(1);
  await act(async () =>
    pane.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    ),
  );
  expect(scale()).toBe(1);
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: {
        mode: "papers",
        papers: { sort: "title", layout: "table" },
      },
    }),
  );
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "-", metaKey: true }),
    ),
  );
  expect(scale()).toBeUndefined();
});

it("applies or dismisses a suggested AI title", async () => {
  await act(async () => {
    useReaderStore.setState({
      documents: [
        {
          ...docs[0],
          metadata: {
            ...docs[0].metadata,
            suggestedTitle: "Suggested paper title",
          },
        },
        docs[1],
      ],
    });
    usePaperUI.setState({ selectedId: "a" });
  });
  expect(
    host.querySelector<HTMLTextAreaElement>('textarea[aria-label="标题"]')
      ?.value,
  ).toBe(docs[0].title);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="应用 AI 建议标题：Suggested paper title"]',
      )!
      .click(),
  );
  expect(api.update).toHaveBeenLastCalledWith("a", {
    title: "Suggested paper title",
    metadata: { suggestedTitle: "" },
  });
  expect(api.lookupMetadata).toHaveBeenCalledWith("a");
  await act(async () => {
    useReaderStore.setState({
      documents: [
        {
          ...docs[0],
          metadata: { ...docs[0].metadata, suggestedTitle: "Another title" },
        },
        docs[1],
      ],
    });
  });
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="删除 AI 建议标题"]',
      )!
      .click(),
  );
  expect(api.update).toHaveBeenLastCalledWith("a", {
    metadata: { suggestedTitle: "" },
  });
  await act(async () => {
    useReaderStore.setState({
      documents: [
        {
          ...docs[0],
          metadata: { ...docs[0].metadata, suggestedTitle: docs[0].title },
        },
        docs[1],
      ],
    });
  });
  expect(host.querySelector(".paper-title-suggestion")).toBeNull();
});

it("does not look up the AI title if applying it fails", async () => {
  vi.mocked(api.update).mockRejectedValueOnce(new Error("save failed"));
  await act(async () => {
    useReaderStore.setState({
      documents: [
        {
          ...docs[0],
          metadata: {
            ...docs[0].metadata,
            suggestedTitle: "Suggested paper title",
          },
        },
        docs[1],
      ],
    });
    usePaperUI.setState({ selectedId: "a" });
  });
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="应用 AI 建议标题：Suggested paper title"]',
      )!
      .click(),
  );
  expect(api.update).toHaveBeenLastCalledWith("a", {
    title: "Suggested paper title",
    metadata: { suggestedTitle: "" },
  });
  expect(api.lookupMetadata).not.toHaveBeenCalled();
});

it("opens the shared export dialog for the context-clicked paper", async () => {
  await act(async () =>
    row(docs[1].title).dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  expect(menuItem("引用")).toBeUndefined();
  expect(menuItem("导出译文 PDF")).toBeUndefined();
  expect(menuItem("导出译文 Markdown")).toBeUndefined();
  expect(menuItem("导出带批注的 PDF")).toBeUndefined();
  await act(async () => menuItem("导出…").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  // The clicked document must be used even while another paper is selected.
  const toggles = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
  await act(async () =>
    toggles.find((el) => el.textContent === "批注")!.click(),
  );
  await act(async () =>
    toggles.find((el) => el.textContent === "原文")!.click(),
  );
  await act(async () =>
    toggles.find((el) => el.textContent === "导出")!.click(),
  );
  expect(api.annotations).toHaveBeenCalledWith(
    docs[1].id,
    expect.any(AbortSignal),
  );
});

it("switches to the third graph view, leaves batch mode, and keeps paper selection separate from opening", async () => {
  await import("./PaperGraph");
  await act(async () => usePaperUI.getState().startPicking(["a"]));
  const graphTab = host.querySelector<HTMLButtonElement>(
    '[role="tab"][aria-label="图谱"]',
  )!;
  await act(async () => graphTab.click());
  expect(api.saveLibraryPreferences).toHaveBeenLastCalledWith(
    expect.objectContaining({
      papers: expect.objectContaining({ layout: "graph" }),
    }),
    expect.any(Object),
  );
  expect(usePaperUI.getState().picking).toBe(false);
  expect(host.querySelector('[aria-label="排序"]')).toBeNull();
  const node = host.querySelector<HTMLButtonElement>(
    '.paper-graph-node[aria-label="论文：Attention Is All You Need"]',
  )!;
  expect(node).not.toBeNull();
  await act(async () => node.click());
  expect(usePaperUI.getState().selectedId).toBe("a");
  expect(open).not.toHaveBeenCalled();
  await act(async () =>
    node.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(open).toHaveBeenCalledExactlyOnceWith(docs[0]);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[role="tab"][aria-label="表格"]')!
      .click(),
  );
  expect(host.querySelector("table")).not.toBeNull();
  expect(useReaderStore.getState().libraryPreferences.papers?.layout).toBe(
    "table",
  );
});

it("updates paper node and inspector titles when bilingual display changes in graph view", async () => {
  // Load the same lazy graph chunk used by the library before changing its view.
  await import("./PaperGraph");
  const translatedTitle = "注意力就是你所需要的一切";
  await act(async () =>
    useReaderStore.setState({
      documents: [
        { ...docs[0], metadata: { ...docs[0].metadata, translatedTitle } },
        docs[1],
      ],
      libraryPreferences: { mode: "papers", papers: { layout: "graph" } },
    }),
  );
  const node = host.querySelector<HTMLButtonElement>(
    '.paper-graph-node[aria-label="论文：Attention Is All You Need"]',
  )!;
  const inspector = host.querySelector('[aria-label="图谱文字视图"]')!;
  expect(node.textContent).not.toContain(translatedTitle);
  expect(inspector.textContent).not.toContain(translatedTitle);

  await act(async () =>
    useReaderStore.setState(({ libraryPreferences }) => ({
      libraryPreferences: { ...libraryPreferences, showBilingualTitles: true },
    })),
  );
  expect(node.textContent).toContain(docs[0].title);
  expect(node.textContent).toContain(translatedTitle);
  expect(inspector.textContent).toContain(translatedTitle);
  await act(async () => node.click());
  expect(
    inspector.querySelector(".paper-graph-current")?.textContent,
  ).toContain(translatedTitle);

  await act(async () =>
    useReaderStore.setState(({ libraryPreferences }) => ({
      libraryPreferences: { ...libraryPreferences, showBilingualTitles: false },
    })),
  );
  expect(node.textContent).toBe(docs[0].title);
  expect(inspector.textContent).not.toContain(translatedTitle);
  expect(usePaperUI.getState().selectedId).toBe(docs[0].id);
});

it("uses row edges to reorder categories and the middle to reparent a whole subtree", async () => {
  await act(async () =>
    useReaderStore.getState().setLibraryPreferences({
      papers: {
        categories: ["ML", "ML/Vision", "AI"],
        collapsed: ["AI"],
        pinned: ["folder:ML/Vision"],
      },
    }),
  );
  async function drag(source: string, target: string, y: number) {
    const row = (name: string) =>
      [...host.querySelectorAll<HTMLElement>(".paper-nav-node")].find(
        (node) =>
          node.querySelector(".paper-nav-item")?.getAttribute("title") === name,
      )!;
    const a = row(source),
      b = row(target);
    expect(a.draggable).toBe(true);
    vi.spyOn(b, "getBoundingClientRect").mockReturnValue({
      top: 0,
      height: 40,
    } as DOMRect);
    const data = new Map<string, string>();
    const transfer = {
      get types() {
        return [...data.keys()];
      },
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) || "",
    };
    const fire = (el: HTMLElement, type: string) =>
      el.dispatchEvent(
        Object.assign(
          new MouseEvent(type, { clientY: y, bubbles: true, cancelable: true }),
          { dataTransfer: transfer },
        ),
      );
    await act(async () => {
      fire(a, "dragstart");
      fire(b, "dragover");
      fire(b, "drop");
      fire(a, "dragend");
    });
  }
  await drag("AI", "ML", 2);
  expect(
    useReaderStore.getState().libraryPreferences.papers?.categories,
  ).toEqual(["AI", "ML", "ML/Vision"]);
  expect(api.changeLibraryFolder).not.toHaveBeenCalled();
  await drag("ML", "AI", 20);
  expect(api.changeLibraryFolder).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "ML",
    "AI/ML",
    expect.objectContaining({
      categories: ["AI", "AI/ML", "AI/ML/Vision"],
      collapsed: [],
      pinned: ["folder:AI/ML/Vision"],
    }),
    expect.any(Object),
  );
});

it("does not persist a later preference snapshot containing a rejected folder move", async () => {
  const before = useReaderStore.getState().libraryPreferences;
  vi.mocked(api.changeLibraryFolder).mockRejectedValueOnce(
    new Error("collision"),
  );
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce(before);
  await act(async () => {
    const moving = updateLibraryPreferences(
      { papers: { categories: ["AI/ML"] } },
      ({ papers }) => api.changeLibraryFolder("papers", "ML", "AI/ML", papers),
    );
    const later = updateLibraryPreferences({
      papers: {
        ...useReaderStore.getState().libraryPreferences.papers,
        layout: "table",
      },
    });
    expect(
      (await Promise.allSettled([moving, later])).map(
        (result) => result.status,
      ),
    ).toEqual(["rejected", "rejected"]);
  });
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(useReaderStore.getState().libraryPreferences).toEqual(before);
});

const draftRule = {
  mode: "papers",
  papers: {
    layout: "card",
    smartCategories: [{ id: "s", name: "Drafts", tags: ["Draft"] }],
  },
} satisfies LibraryPreferences;

it("renames smart category rules after earlier preference snapshots are saved", async () => {
  useReaderStore.setState({ libraryPreferences: draftRule });
  let finish!: () => void;
  vi.mocked(api.saveLibraryPreferences).mockImplementationOnce(
    (value) =>
      new Promise((resolve) => {
        finish = () => resolve(value);
      }),
  );
  let renaming!: Promise<{ changed: number }>;
  await act(async () => {
    void savePaperPreferences((prefs) => ({ ...prefs, layout: "table" }));
    renaming = changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
  });
  expect(api.changeLibraryTag).not.toHaveBeenCalled();
  const renamed = {
    layout: "table" as const,
    smartCategories: [{ id: "s", name: "Drafts", tags: ["Final"] }],
  };
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce({
    mode: "papers",
    papers: renamed,
  });
  await act(async () => {
    finish();
    await renaming;
  });
  expect(api.changeLibraryTag).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "Draft",
    "Final",
    { expectedDocuments: tagIdentities("a") },
  );
  await act(async () => {
    await savePaperPreferences((prefs) => ({ ...prefs, sort: "title" }));
  });
  expect(api.saveLibraryPreferences).toHaveBeenLastCalledWith(
    {
      mode: "papers",
      papers: { ...renamed, sort: "title" },
    },
    expect.any(Object),
  );
});

it("reloads preferences instead of saving old rules after a rename with an unknown outcome", async () => {
  useReaderStore.setState({ libraryPreferences: draftRule });
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
    new Error("connection lost"),
  );
  vi.mocked(api.libraryPreferences).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await expect(
      changePaperLibraryTag("Draft", "Final", tagIdentities("a")),
    ).rejects.toThrow("connection lost");
  });
  // The rename committed after all.
  const persisted = {
    ...draftRule,
    papers: {
      ...draftRule.papers,
      smartCategories: [{ id: "s", name: "Drafts", tags: ["Final"] }],
    },
  };
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce(persisted);
  await act(async () => {
    await savePaperPreferences((prefs) => ({ ...prefs, layout: "table" }));
  });
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(useReaderStore.getState().libraryPreferences).toEqual(persisted);
  await act(async () => {
    await savePaperPreferences((prefs) => ({ ...prefs, layout: "table" }));
  });
  expect(api.saveLibraryPreferences).toHaveBeenCalledExactlyOnceWith(
    {
      ...persisted,
      papers: { ...persisted.papers, layout: "table" },
    },
    expect.any(Object),
  );
});

it("protects per-paper tag edits after a rename response and both document reloads fail", async () => {
  const stale = { ...docs[0], tags: ["Draft"] };
  const committed = { ...stale, tags: ["Final"] };
  useReaderStore.setState({
    documents: [stale],
    libraryPreferences: draftRule,
  });
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
    new TypeError("connection lost"),
  );
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce({
    ...draftRule,
    papers: { smartCategories: [{ id: "s", name: "Drafts", tags: ["Final"] }] },
  });
  vi.mocked(api.documents)
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("still offline"));
  await act(async () => {
    await expect(
      changePaperLibraryTag("Draft", "Final", tagIdentities(stale.id)),
    ).rejects.toThrow("connection lost");
  });
  expect(useReaderStore.getState().documents[0].tags).toEqual(["Draft"]);
  expect(
    useReaderStore.getState().libraryPreferences.papers?.smartCategories?.[0]
      .tags,
  ).toEqual(["Final"]);

  await act(async () => {
    expect(await addTags([stale], ["Keep"])).toBe(0);
  });
  expect(api.update).not.toHaveBeenCalled();

  // A newer library refresh supersedes this read, then fails itself.
  let release!: (value: Document[]) => void;
  vi.mocked(api.documents).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let editing!: Promise<number>;
  await act(async () => {
    editing = addTags([stale], ["Keep"]);
  });
  vi.mocked(api.documents).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await expect(refreshLibrary()).rejects.toThrow("offline");
    release([committed]);
    expect(await editing).toBe(0);
  });
  expect(api.update).not.toHaveBeenCalled();
  vi.mocked(api.documents).mockResolvedValueOnce([committed]);
  await act(async () => {
    expect(await addTags([stale], ["Keep"])).toBe(1);
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith(stale.id, {
    tags: ["Final", "Keep"],
    expectedTags: ["Final"],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });
});

it("reports a truncated rename response and its recovery without logging user data", async () => {
  const error = new SyntaxError("private response fragment");
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(error);
  await act(async () => {
    await expect(
      changePaperLibraryTag(
        "Private draft",
        "Secret title",
        tagIdentities("private-id"),
      ),
    ).rejects.toBe(error);
  });
  expect(reportDiagnostic).toHaveBeenCalledWith({
    event: "paper.tag_change.failed",
    level: "error",
    operation: "rename",
    reasonCode: "invalid_response",
    documentsRefresh: "reloaded",
    trashRefresh: "reloaded",
  });
});

it("recovers the committed smart rules before a second tag rename", async () => {
  useReaderStore.setState({ libraryPreferences: draftRule });
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
    new Error("connection lost"),
  );
  vi.mocked(api.libraryPreferences)
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("still offline"));
  await act(async () => {
    await expect(
      changePaperLibraryTag("Draft", "Final", tagIdentities("a")),
    ).rejects.toThrow("connection lost");
    await expect(
      changePaperLibraryTag("Final", "Published", tagIdentities("a")),
    ).rejects.toThrow("still offline");
  });
  expect(api.changeLibraryTag).toHaveBeenCalledTimes(1);

  const persisted = {
    ...draftRule.papers,
    sort: "title" as const,
    smartCategories: [{ id: "s", name: "Drafts", tags: ["Final", "Keep"] }],
  };
  const renamed = {
    ...persisted,
    smartCategories: [{ id: "s", name: "Drafts", tags: ["Published", "Keep"] }],
  };
  let finishReload!: (value: LibraryPreferences) => void;
  vi.mocked(api.libraryPreferences).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishReload = resolve;
      }),
  );
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce({
    mode: "papers",
    papers: renamed,
  });
  let renaming!: Promise<{ changed: number }>;
  await act(async () => {
    renaming = changePaperLibraryTag("Final", "Published", tagIdentities("a"));
  });
  await act(async () => {
    const editing = savePaperPreferences((prefs) => ({
      ...prefs,
      layout: "table",
    }));
    finishReload({ mode: "papers", papers: persisted });
    await Promise.all([renaming, editing]);
  });
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(api.changeLibraryTag).toHaveBeenLastCalledWith(
    "papers",
    "Final",
    "Published",
    { expectedDocuments: tagIdentities("a") },
  );
  expect(useReaderStore.getState().libraryPreferences.papers).toEqual(renamed);
});

it("saves book sidebar preferences when renaming a book category", async () => {
  const papers = { categories: ["Research"] };
  await act(async () => {
    useReaderStore.getState().setLibraryPreferences({
      books: { categories: ["Reading"], pinned: ["folder:Reading"] },
      papers,
    });
    expect(await renameCategory("books", "Reading", "Finished")).toBe(true);
  });
  expect(api.changeLibraryFolder).toHaveBeenCalledExactlyOnceWith(
    "books",
    "Reading",
    "Finished",
    expect.objectContaining({
      categories: ["Finished"],
      pinned: ["folder:Finished"],
    }),
    expect.any(Object),
  );
  expect(useReaderStore.getState().libraryPreferences.papers).toEqual(papers);
});

it("queues a category rename behind a pending folder move", async () => {
  let finish!: () => void;
  vi.mocked(api.changeLibraryFolder).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ changed: 1 });
      }),
  );
  let moving!: Promise<void>, renaming!: Promise<boolean>;
  await act(async () => {
    moving = updateLibraryPreferences(
      { papers: { categories: ["AI", "AI/ML"] } },
      ({ papers }) => api.changeLibraryFolder("papers", "ML", "AI/ML", papers),
    );
    renaming = renameCategory("papers", "AI/ML", "AI/Renamed");
  });
  expect(api.changeLibraryFolder).toHaveBeenCalledOnce();
  await act(async () => {
    finish();
    await moving;
    expect(await renaming).toBe(true);
  });
  expect(api.changeLibraryFolder).toHaveBeenLastCalledWith(
    "papers",
    "AI/ML",
    "AI/Renamed",
    expect.objectContaining({
      categories: expect.arrayContaining(["AI", "AI/Renamed"]),
    }),
    expect.any(Object),
  );
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
});

it("deletes a category and its tree in one folder request", async () => {
  await act(async () => {
    useReaderStore.getState().setLibraryPreferences({
      papers: { categories: ["ML", "ML/Vision", "AI"] },
    });
    await deleteCategory("papers", "ML");
  });
  expect(api.changeLibraryFolder).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "ML",
    undefined,
    expect.objectContaining({ categories: ["AI"] }),
    expect.any(Object),
  );
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
});

const latestRules = {
  mode: "papers",
  papers: {
    categories: ["NewFolder"],
    smartCategories: [{ id: "s", name: "Drafts", tags: ["Final", "Keep"] }],
  },
} satisfies LibraryPreferences;

it("uses the persisted rename rules for subsequent preference saves", async () => {
  await act(async () =>
    useReaderStore.setState({ libraryPreferences: draftRule }),
  );
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce(latestRules);
  await act(async () => {
    await changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
    await savePaperPreferences((prefs) => ({ ...prefs, layout: "table" }));
  });
  expect(api.saveLibraryPreferences).toHaveBeenCalledExactlyOnceWith(
    {
      ...latestRules,
      papers: { ...latestRules.papers, layout: "table" },
    },
    expect.any(Object),
  );
});

it("recovers persisted rules after a failed smart category deletion", async () => {
  await act(async () =>
    useReaderStore.setState({ libraryPreferences: draftRule }),
  );
  vi.mocked(api.saveLibraryPreferences).mockRejectedValueOnce(
    new Error("offline"),
  );
  vi.mocked(api.libraryPreferences).mockResolvedValueOnce(latestRules);
  await act(async () => {
    await savePaperPreferences((prefs) => ({ ...prefs, smartCategories: [] }));
    await changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
  });
  expect(useReaderStore.getState().libraryPreferences).toEqual(latestRules);
});

it("verifies tags after a successful rename and failed document refresh", async () => {
  const stale = { ...docs[0], tags: ["Draft"] };
  await act(async () => useReaderStore.setState({ documents: [stale] }));
  vi.mocked(api.documents)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([{ ...stale, tags: ["Final", "Keep"] }]);
  await act(async () => {
    await changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
    await addTags([stale], ["Next"]);
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith("a", {
    tags: ["Final", "Keep", "Next"],
    expectedTags: ["Final", "Keep"],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });
});

it("does not replay an offline tag edit on a paper moved to books", async () => {
  const stale = { ...docs[0], tags: ["Draft"] };
  await act(async () => useReaderStore.setState({ documents: [stale] }));
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(new TypeError("lost"));
  vi.mocked(api.documents)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([{ ...stale, library: "books", tags: ["Final"] }]);
  await act(async () => {
    const rename = changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
    const edit = addTags([stale], ["Next"]);
    await expect(rename).rejects.toThrow("lost");
    await edit;
  });
  expect(api.update).not.toHaveBeenCalled();
  expect(useReaderStore.getState().documents[0].tags).toEqual(["Final"]);
});

it("guards tag and library snapshots when a concurrent write beats the PATCH", async () => {
  const doc = { ...docs[0], tags: ["Final"] };
  await act(async () => useReaderStore.setState({ documents: [doc] }));
  vi.mocked(api.update).mockRejectedValueOnce(new Error("conflict"));
  vi.mocked(api.documents).mockResolvedValueOnce([
    { ...doc, library: "books", tags: ["Final", "Keep"] },
  ]);
  await act(async () => {
    expect(await addTags([doc], ["Next"])).toBe(0);
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith("a", {
    tags: ["Final", "Next"],
    expectedTags: ["Final"],
    expectedLibrary: "papers",
    expectedCreatedAt: docs[0].createdAt,
  });
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("conflict"));
  expect(useReaderStore.getState().documents[0].tags).toEqual([
    "Final",
    "Keep",
  ]);
});

it("blocks stale writes during a rename and after its preference reload fails", async () => {
  await act(async () =>
    useReaderStore.setState({ libraryPreferences: draftRule }),
  );
  vi.mocked(api.libraryPreferences)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(latestRules);
  await act(async () => {
    const rename = changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
    await savePaperPreferences((prefs) => ({ ...prefs, sort: "title" }));
    await expect(rename).resolves.toEqual({ changed: 1 });
    await savePaperPreferences((prefs) => ({ ...prefs, sort: "title" }));
  });
  expect(api.saveLibraryPreferences).not.toHaveBeenCalled();
  expect(useReaderStore.getState().libraryPreferences).toEqual(latestRules);
  expect(reportDiagnostic).toHaveBeenCalledWith({
    event: "paper.tag_change.failed",
    level: "error",
    operation: "rename",
    reasonCode: "preferences_failed",
    documentsRefresh: "reloaded",
    trashRefresh: "reloaded",
  });
});

it("reloads server rules on rename even if preferences failed to load", async () => {
  vi.mocked(api.libraryPreferences)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(latestRules);
  await act(async () => {
    await expect(loadLibraryPreferences()).rejects.toThrow("offline");
    await changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
  });
  expect(api.changeLibraryTag).toHaveBeenCalledExactlyOnceWith(
    "papers",
    "Draft",
    "Final",
    { expectedDocuments: tagIdentities("a") },
  );
  expect(useReaderStore.getState().libraryPreferences).toEqual(latestRules);
});

it.each([200, 409])(
  "keeps the active library and its trash after a tag rename returns %i",
  async (status) => {
    const persisted = { mode: "books", primaryMode: "papers" } as const;
    vi.mocked(api.libraryPreferences)
      .mockResolvedValueOnce({ ...draftRule, ...persisted })
      .mockResolvedValueOnce({ ...latestRules, ...persisted });
    vi.mocked(api.trash).mockResolvedValueOnce([docs[1]]);
    if (status === 409)
      vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
        Object.assign(new Error("conflict"), { status }),
      );
    await act(async () => {
      await loadLibraryPreferences();
      const rename = changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
      if (status === 409) await expect(rename).rejects.toThrow("conflict");
      else await rename;
    });
    expect(api.trash).toHaveBeenCalledWith("papers");
    expect(useReaderStore.getState()).toMatchObject({
      libraryPreferences: { ...latestRules, primaryMode: "papers" },
      trash: [docs[1]],
      trashStatus: { library: "papers" },
    });
  },
);

it("does not replay an offline tag edit on a reimport of the same PDF", async () => {
  const stale = { ...docs[0], tags: ["Draft"] };
  const reimport = { ...stale, createdAt: "2026-12-01T00:00:00Z", tags: [] };
  await act(async () => useReaderStore.setState({ documents: [stale] }));
  vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(new TypeError("lost"));
  vi.mocked(api.documents)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([reimport]);
  await act(async () => {
    const rename = changePaperLibraryTag("Draft", "Final", tagIdentities("a"));
    const edit = addTags([stale], ["Next"]);
    await expect(rename).rejects.toThrow("lost");
    expect(await edit).toBe(0);
  });
  expect(api.update).not.toHaveBeenCalled();
  expect(useReaderStore.getState().documents).toEqual([reimport]);
});

it("discards queued stale saves after another client renames a tag", async () => {
  const old = {
    papers: {
      smartCategories: [{ id: "s", name: "Drafts", tags: ["Draft", "Keep"] }],
    },
  };
  vi.mocked(api.libraryPreferences)
    .mockResolvedValueOnce(old)
    .mockResolvedValueOnce(latestRules);
  vi.mocked(api.saveLibraryPreferences).mockRejectedValueOnce(
    Object.assign(new Error("书库设置已更新，请重试"), { status: 409 }),
  );
  await act(async () => {
    await loadLibraryPreferences();
    await Promise.all([
      savePaperPreferences((prefs) => ({ ...prefs, sort: "title" })),
      savePaperPreferences((prefs) => ({ ...prefs, layout: "table" })),
    ]);
  });
  expect(api.saveLibraryPreferences).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("重试"));
  expect(useReaderStore.getState().libraryPreferences).toEqual(latestRules);
  await act(async () => {
    await savePaperPreferences((prefs) => ({ ...prefs, sort: "title" }));
  });
  expect(vi.mocked(api.saveLibraryPreferences).mock.calls[1][0]).toEqual({
    ...latestRules,
    papers: { ...latestRules.papers, sort: "title" },
  });
});

it.each(["rename", "remove"])(
  "keeps the confirmed identities when a PDF is reimported before queued %s",
  async (operation) => {
    const original = { ...docs[0], tags: ["Draft"] };
    const current = { ...original, createdAt: "2026-12-01T00:00:00Z" };
    const trash = {
      ...docs[1],
      tags: ["Draft"],
      createdAt: "2026-09-01T00:00:00Z",
    };
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(api.update).mockImplementationOnce(async () => {
      await blocked;
      return original;
    });
    vi.mocked(api.documents).mockResolvedValue([current]);
    vi.mocked(api.trash).mockResolvedValueOnce([trash]);
    vi.mocked(api.changeLibraryTag).mockRejectedValueOnce(
      Object.assign(new Error("确认已过期"), { status: 409 }),
    );
    let prior!: Promise<number>;
    await act(async () => {
      useReaderStore.setState({ documents: [original], trash: [trash] });
      prior = addTags([original], ["Pending"]);
    });
    const rename = operation === "rename";
    const confirm = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button',
        ),
      ]
        .find(
          (control) =>
            control.textContent === (rename ? "确认改名" : "确认移除"),
        )!
        .click();
    try {
      expect(api.update).toHaveBeenCalledOnce();
      await act(async () => button("按标签筛选").click());
      const label = rename ? "重命名标签 #Draft" : "从论文库移除标签 #Draft";
      await act(async () =>
        document
          .querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
          .click(),
      );
      const dialog = document.querySelector('[role="dialog"]')!;
      if (rename) {
        const input = dialog.querySelector("input")!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(input, "Final");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }
      await act(async () => confirm());
      expect(api.changeLibraryTag).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        release();
        await prior;
      });
    }
    expect(useReaderStore.getState().documents).toEqual([current]);
    expect(api.changeLibraryTag).toHaveBeenCalledExactlyOnceWith(
      "papers",
      "Draft",
      rename ? "Final" : undefined,
      {
        expectedDocuments: [
          { id: original.id, createdAt: original.createdAt },
          { id: trash.id, createdAt: trash.createdAt },
        ],
      },
    );
    expect(toast.error).toHaveBeenCalledWith("确认已过期");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => confirm());
    expect(api.changeLibraryTag).toHaveBeenLastCalledWith(
      "papers",
      "Draft",
      rename ? "Final" : undefined,
      {
        expectedDocuments: [
          { id: current.id, createdAt: current.createdAt },
          { id: trash.id, createdAt: trash.createdAt },
        ],
      },
    );
  },
);
