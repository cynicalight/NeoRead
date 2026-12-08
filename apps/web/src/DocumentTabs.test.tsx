// @vitest-environment jsdom
import { act, useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultTheme, type Document } from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { paper } from "./papers/fixtures";
import { useReaderStore } from "./store";
import { DocumentTabs, ReadingWorkspaces } from "./DocumentTabs";
import { WorkbenchLauncher } from "./workbench/WorkbenchLauncher";
import { registerTabCloseGuard } from "./document-tab-guards";
import { flushProgress } from "./progress";
import { toast } from "sonner";
import { forwardReaderShortcut } from "./shortcuts/shortcuts";
const fixture = vi.hoisted(() => ({
  mounts: [] as string[],
  unmounts: [] as string[],
  documents: [] as Document[],
}));
vi.mock("@neoread/api", () => ({
  api: { documents: vi.fn(async () => fixture.documents) },
}));
vi.mock("./progress", () => ({ flushProgress: vi.fn(async () => {}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("./Workspace", () => ({
  Workspace: ({ document: doc }: { document: Document }) => {
    const [draft, setDraft] = useState("");
    const current = useRef(draft);
    current.current = draft;
    useEffect(() => {
      fixture.mounts.push(doc.id);
      const remove = registerTabCloseGuard(doc.id, () =>
        current.current ? { message: "未发送内容" } : null,
      );
      return () => {
        fixture.unmounts.push(doc.id);
        remove();
      };
    }, []);
    return (
      <input
        aria-label={`问题 ${doc.id}`}
        value={draft}
        onInput={(event) => setDraft(event.currentTarget.value)}
      />
    );
  },
}));
vi.mock("./workbench/LiveWorkbench", () => ({
  LiveWorkbench: ({ active }: { active: boolean }) => {
    const [draft, setDraft] = useState("");
    return (
      <input
        aria-label="工作台草稿"
        data-active={active}
        value={draft}
        onInput={(event) => setDraft(event.currentTarget.value)}
      />
    );
  },
}));
let root: Root, host: HTMLDivElement;
const docs = [
  paper({ id: "a", title: "Alpha" }),
  paper({ id: "b", title: "Beta" }),
  paper({ id: "c", title: "Gamma" }),
];
function Harness() {
  const s = useReaderStore();
  return (
    <TooltipProvider>
      <DocumentTabs
        onSelect={s.open}
        onLibrary={() => s.open(null)}
        onNew={() => s.open(null)}
      />
      <ReadingWorkspaces
        theme={s.theme}
        jobs={[]}
        onLibrary={() => s.open(null)}
        onSettings={() => {}}
        onAbout={() => {}}
      />
      <WorkbenchLauncher onOpen={s.openWorkbench} />
    </TooltipProvider>
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.mounts.length = 0;
  fixture.unmounts.length = 0;
  fixture.documents = docs;
  useReaderStore.setState({
    documents: docs,
    tabIds: [],
    visitedTabs: [],
    active: null,
    workbench: null,
    closedTabGroups: [],
    sessionReady: true,
    theme: { ...defaultTheme, reducedMotion: true },
    libraryPreferences: { mode: "papers" },
  });
  useReaderStore.getState().openMany(docs);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const el = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) =>
      button.getAttribute("aria-label") === label ||
      button.textContent === label,
  )!;
  expect(el).toBeTruthy();
  await act(async () => el.click());
}
it("loads restored tabs lazily and keeps drafts/readers alive when switching or returning to the library", async () => {
  expect(fixture.mounts).toEqual(["a"]);
  const input = host.querySelector<HTMLInputElement>('[aria-label="问题 a"]')!;
  await act(async () => {
    input.value = "unfinished";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Beta");
  expect(fixture.mounts).toEqual(["a", "b"]);
  expect(
    input.closest<HTMLElement>('[role="tabpanel"]')!.dataset.background,
  ).toBe("");
  expect(fixture.unmounts).toEqual([]);
  await click("Alpha");
  expect(input.value).toBe("unfinished");
  await click("返回文库");
  expect(useReaderStore.getState().active).toBeNull();
  expect(useReaderStore.getState().tabIds).toHaveLength(3);
  expect(fixture.unmounts).toEqual([]);
});

it("shows only the current library's icon on the library tab", async () => {
  const tab = () => host.querySelector<HTMLElement>("#reader-library-tab")!;
  expect(tab().textContent).toBe("");
  expect(tab().getAttribute("aria-label")).toBe("返回文库");
  expect(tab().querySelector("svg.lucide-square-text")).not.toBeNull();
  await act(async () => {
    useReaderStore.setState({ libraryPreferences: { mode: "books" } });
  });
  expect(tab().getAttribute("aria-label")).toBe("返回书库");
  expect(tab().querySelector("svg.lucide-book")).not.toBeNull();
  expect(tab().querySelector("svg.lucide-square-text")).toBeNull();
});
it("lists open documents with their library icon and a destructive close-all item", async () => {
  await click("标签页列表");
  const items = [...document.querySelectorAll('[role="menuitem"]')];
  const alpha = items.find((item) => item.textContent === "Alpha")!;
  expect(alpha.querySelector("svg.lucide-square-text")).not.toBeNull();
  expect(
    document.querySelector("#document-tab-a svg.lucide-square-text"),
  ).not.toBeNull();
  const closeAll = items.find((item) => item.textContent === "关闭所有标签页")!;
  expect(closeAll.getAttribute("data-variant")).toBe("destructive");
  expect(closeAll.querySelector("svg.lucide-x")).not.toBeNull();
});
it("warns before discarding a background draft and disposes only the explicitly closed tab", async () => {
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    input.value = "draft";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Beta");
  await click("关闭标签页：Alpha");
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await click("Close");
  expect(fixture.unmounts).toEqual([]);
  await click("关闭标签页：Alpha");
  await click("关闭标签页");
  expect(fixture.unmounts).toEqual(["a"]);
  expect(useReaderStore.getState().active?.id).toBe("b");
  expect(useReaderStore.getState().tabIds).toEqual(["b", "c"]);
});
it("keeps tabs open if progress cannot be saved and supports cycling/numbered keyboard navigation", async () => {
  vi.mocked(flushProgress).mockRejectedValueOnce(new Error("offline"));
  await click("关闭标签页：Alpha");
  expect(useReaderStore.getState().tabIds).toContain("a");
  expect(toast.error).toHaveBeenCalled();
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        ctrlKey: true,
        cancelable: true,
      }),
    ),
  );
  expect(useReaderStore.getState().active?.id).toBe("b");
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "9",
        metaKey: true,
        cancelable: true,
      }),
    ),
  );
  expect(useReaderStore.getState().active?.id).toBe("c");
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "w",
        metaKey: true,
        cancelable: true,
      }),
    ),
  );
  expect(useReaderStore.getState().tabIds).toEqual(["a", "b"]);
});

it("forwards tab navigation and close commands from EPUB frames", async () => {
  const cycle = new KeyboardEvent("keydown", {
    key: "Tab",
    ctrlKey: true,
    cancelable: true,
  });
  await act(async () => forwardReaderShortcut(cycle));
  expect(cycle.defaultPrevented).toBe(true);
  expect(useReaderStore.getState().active?.id).toBe("b");
  const close = new KeyboardEvent("keydown", {
    key: "w",
    metaKey: true,
    cancelable: true,
  });
  await act(async () => forwardReaderShortcut(close));
  expect(close.defaultPrevented).toBe(true);
  expect(useReaderStore.getState().tabIds).toEqual(["a", "c"]);
});

it("checks for new drafts again if saving progress delayed the close", async () => {
  let finish!: () => void;
  vi.mocked(flushProgress).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await click("关闭标签页：Alpha");
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    input.value = "new draft";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => finish());
  expect(useReaderStore.getState().tabIds).toContain("a");
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
});

async function menuClick(text: string) {
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((el) => el.textContent?.trim() === text)!;
  expect(item).toBeTruthy();
  await act(async () => item.click());
}
it("finds documents in the tab list and reopens a closed group after all tabs were closed", async () => {
  await click("标签页列表");
  await menuClick("Gamma");
  expect(useReaderStore.getState().active?.id).toBe("c");
  await click("标签页列表");
  await menuClick("关闭所有标签页");
  expect(useReaderStore.getState().tabIds).toEqual([]);
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "t",
        metaKey: true,
        shiftKey: true,
        cancelable: true,
      }),
    ),
  );
  expect(useReaderStore.getState().tabIds).toEqual(["a", "b", "c"]);
  expect(useReaderStore.getState().active?.id).toBe("c");
});
it("keeps every tab if a group contains a saving document, and identifies affected documents", async () => {
  await click("Beta");
  const remove = registerTabCloseGuard("b", () => ({
    blocked: true,
    message: "批注正在保存",
  }));
  await click("标签页列表");
  await menuClick("关闭所有标签页");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "Alpha",
  );
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "批注正在保存",
  );
  expect(useReaderStore.getState().tabIds).toHaveLength(3);
  await click("Close");
  remove();
});
it("closes a background tab with the middle button and restores keyboard focus to the active tab", async () => {
  const tab = document.getElementById("document-tab-b")!;
  await act(async () =>
    tab.dispatchEvent(
      new MouseEvent("auxclick", {
        bubbles: true,
        button: 1,
        cancelable: true,
      }),
    ),
  );
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  expect(useReaderStore.getState().tabIds).toEqual(["a", "c"]);
  expect(useReaderStore.getState().active?.id).toBe("a");
  expect(document.activeElement?.id).toBe("document-tab-a");
});

it("does not steal focus from the current chat when closing a background tab with the middle button", async () => {
  const input = host.querySelector<HTMLInputElement>('[aria-label="问题 a"]')!;
  input.focus();
  await act(async () =>
    document.getElementById("document-tab-b")!.dispatchEvent(
      new MouseEvent("auxclick", {
        bubbles: true,
        button: 1,
        cancelable: true,
      }),
    ),
  );
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  expect(document.activeElement).toBe(input);
});
it("closes only the right-side tabs from a tab's context menu", async () => {
  const tab = document.getElementById("document-tab-b")!;
  await act(async () =>
    tab.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        button: 2,
        cancelable: true,
        clientX: 40,
        clientY: 20,
      }),
    ),
  );
  await menuClick("关闭右侧标签页");
  expect(useReaderStore.getState().tabIds).toEqual(["a", "b"]);
  expect(useReaderStore.getState().active?.id).toBe("a");
});
it("moves a tab from its context menu and saves the new order", async () => {
  const tab = document.getElementById("document-tab-a")!;
  await act(async () =>
    tab.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        button: 2,
        cancelable: true,
        clientX: 40,
        clientY: 20,
      }),
    ),
  );
  await menuClick("向右移动");
  const state = useReaderStore.getState();
  expect(state.tabIds).toEqual(["b", "a", "c"]);
  expect(state.active?.id).toBe("a");
  expect(state.theme.readingSession?.documentIds).toEqual(["b", "a", "c"]);
});
it("keeps the tab mounted until its close animation finishes when motion is enabled", async () => {
  vi.useFakeTimers();
  try {
    await act(async () =>
      useReaderStore.getState().setTheme({ reducedMotion: false }),
    );
    await click("关闭标签页：Beta");
    expect(useReaderStore.getState().tabIds).toContain("b");
    await act(async () => vi.advanceTimersByTimeAsync(149));
    expect(useReaderStore.getState().tabIds).toContain("b");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(useReaderStore.getState().tabIds).toEqual(["a", "c"]);
    expect(document.getElementById("document-tab-b")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("drags equal-width document tabs into both end slots without remounting readers", async () => {
  const drag = async (startX: number, endX: number) => {
    const tabs = host.querySelectorAll<HTMLElement>(".document-tab");
    tabs.forEach((tab, i) =>
      Object.defineProperties(tab, {
        offsetWidth: { configurable: true, value: 100 },
        offsetLeft: { configurable: true, value: 100 * i },
      }),
    );
    const tab = host.querySelector('[data-tab-id="a"] .document-tab-trigger')!;
    await act(async () => {
      tab.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: startX }),
      );
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: endX }));
      window.dispatchEvent(new MouseEvent("pointerup"));
    });
  };
  await drag(50, 250);
  expect(useReaderStore.getState().tabIds).toEqual(["b", "c", "a"]);
  await drag(250, 50);
  expect(useReaderStore.getState().theme.readingSession?.documentIds).toEqual([
    "a",
    "b",
    "c",
  ]);
  expect(fixture.unmounts).toEqual([]);
});

it("restores the selected reader after closing the workbench", async () => {
  await act(async () => useReaderStore.getState().closeTabs(["b", "c"]));
  await act(async () => useReaderStore.getState().openWorkbench());
  expect(
    host.querySelector("#reader-workbench-tab")?.getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    host.querySelector<HTMLElement>("#document-panel-a")?.dataset.background,
  ).toBe("");
  await click("关闭工作台");
  expect(host.querySelector("#reader-workbench-panel")).toBeNull();
  expect(
    host.querySelector("#document-tab-a")?.getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    host.querySelector<HTMLElement>("#document-panel-a")?.dataset.background,
  ).toBeUndefined();
  expect(fixture.unmounts).toEqual([]);
});

it("keeps the same global workbench when readers open, change or disappear", async () => {
  const selected = () =>
    host.querySelector("#reader-workbench-tab")?.getAttribute("aria-selected");
  const draft = () =>
    host.querySelector<HTMLInputElement>('[aria-label="工作台草稿"]')!;
  await act(async () => useReaderStore.getState().openWorkbench());
  const input = draft();
  await act(async () => {
    input.value = "待发送";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Beta");
  expect(selected()).toBe("false");
  expect(draft().dataset.active).toBe("false");
  await click("标签页列表");
  await menuClick("工作台");
  expect(selected()).toBe("true");
  expect(useReaderStore.getState().active?.id).toBe("b");
  await act(async () => useReaderStore.getState().setDocuments([]));
  expect(selected()).toBe("true");
  expect(useReaderStore.getState().active).toBeNull();
  await click("返回文库");
  expect(selected()).toBe("false");
  await click("工作台");
  expect(selected()).toBe("true");
  expect(draft()).toBe(input);
  expect(draft().value).toBe("待发送");
});

it("opens the global workbench from the floating launcher with no open documents", async () => {
  await act(async () => {
    useReaderStore.getState().open(null);
    useReaderStore.getState().setDocuments([]);
  });
  expect(host.querySelector(".document-tabbar")).toBeNull();
  const cloud = host.querySelector<HTMLButtonElement>(
    '[aria-label="工作台快捷入口"]',
  )!;
  await act(async () =>
    cloud.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
  );
  expect(host.querySelector("#reader-workbench-panel")).toBeNull();
  await act(async () =>
    cloud.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
    ),
  );
  const panel = host.querySelector<HTMLElement>("#reader-workbench-panel")!;
  expect(panel.querySelector('[aria-label="工作台草稿"]')).not.toBeNull();
  expect(useReaderStore.getState().active).toBeNull();
  expect(useReaderStore.getState().tabIds).toEqual([]);
  await click("关闭工作台");
  expect(host.querySelector("#reader-workbench-panel")).toBeNull();
});

it("moves the floating workbench launcher without opening it and keeps it within the window", async () => {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("innerHeight", 600);
  const cloud = host.querySelector<HTMLButtonElement>(
    '[aria-label="工作台快捷入口"]',
  )!;
  const launcher = cloud.parentElement!;
  const rect = vi.spyOn(launcher, "getBoundingClientRect").mockReturnValue(
    new DOMRect(712, 512, 64, 64),
  );
  cloud.setPointerCapture = () => {};
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      clientX: x,
      clientY: y,
    });
    Object.defineProperty(event, "pointerId", { value: 1 });
    cloud.dispatchEvent(event);
  };
  const mouse = (type: string, detail: number) =>
    cloud.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
  await act(async () => {
    pointer("pointerdown", 744, 544);
    pointer("pointermove", 742, 543);
  });
  expect(launcher.style.left).toBe("");
  await act(async () => {
    pointer("pointermove", 430, 210);
    pointer("pointerup", 430, 210);
    mouse("click", 1);
    mouse("dblclick", 2);
  });
  expect(launcher.style.left).toBe("398px");
  expect(launcher.style.top).toBe("178px");
  expect(useReaderStore.getState().workbench).toBeNull();

  await act(async () => {
    vi.stubGlobal("innerWidth", 360);
    vi.stubGlobal("innerHeight", 220);
    window.dispatchEvent(new Event("resize"));
  });
  expect(launcher.style.left).toBe("288px");
  expect(launcher.style.top).toBe("148px");

  await act(async () => {
    pointer("pointerdown", 320, 180);
    mouse("click", 2);
    mouse("dblclick", 2);
  });
  expect(useReaderStore.getState().workbench).toBeNull();
  await act(async () => {
    pointer("pointercancel", 320, 180);
    pointer("pointerdown", 320, 180);
    pointer("pointerup", 320, 180);
    mouse("click", 1);
    mouse("dblclick", 2);
  });
  expect(useReaderStore.getState().workbench?.active).toBe(true);
  expect(launcher.style.left).toBe("288px");
  rect.mockReturnValue(new DOMRect(288, 148, 64, 64));
  await act(async () =>
    cloud.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" })),
  );
  expect(launcher.style.left).toBe("272px");
  expect(launcher.style.top).toBe("148px");
});
