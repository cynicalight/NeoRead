// @vitest-environment jsdom
import { act, createRef, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, RequestError, type SpeechConfig } from "@neoread/api";
import type { ReaderAdapter } from "@neoread/core";
import { deferred, mockClips as mockAudio } from "./test-helpers";
import { ReadAloud, type ReadAloudHandle } from "./ReadAloud";

const config: SpeechConfig = {
  provider: "fish",
  baseUrl: "https://api.fish.audio",
  voice: "",
  model: "s3-pro",
  hasKey: true,
  revision: "saved",
};
let root: Root, host: HTMLDivElement;
const handle = createRef<ReadAloudHandle>();
const callsToSpeech = () => vi.mocked(api.synthesizeSpeech).mock.calls;
const renderDock = (props: Partial<ComponentProps<typeof ReadAloud>> = {}) =>
  act(async () =>
    root.render(<ReadAloud ref={handle} pdf page={1} highlight {...props} />),
  );
const click = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (button) =>
      button.getAttribute("aria-label") === name ||
      button.textContent?.trim() === name,
  );
  expect(button, name).toBeDefined();
  await act(async () => button!.click());
};

async function openSettings() {
  await click("朗读");
  await click("朗读设置");
}

async function chooseOption(label: string, field = "朗读服务") {
  await click(field);
  expect(
    document
      .querySelector('[data-slot="select-content"]')
      ?.getAttribute("data-align-trigger"),
  ).toBe("false");
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((item) => item.textContent === label);
  expect(option, label).toBeDefined();
  await act(async () => {
    option!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    option!.click();
  });
}

async function editInput(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.blur());
}

beforeEach(async () => {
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
  vi.spyOn(api, "speechConfig").mockResolvedValue(config);
  vi.spyOn(api, "speechModels").mockResolvedValue({ models: [] });
  vi.spyOn(api, "synthesizeSpeech").mockImplementation(
    () => new Promise(() => {}),
  );
  vi.spyOn(api, "saveSpeechConfig").mockResolvedValue(config);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const reader = {
    getSpeechPage: async (page: number) => [{ text: `第${page}页原文。` }],
    getPageCount: () => 5,
  } as unknown as ReaderAdapter;
  await renderDock({ reader, page: 3 });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens without sending text, reads the current page on demand and stops loading", async () => {
  await click("朗读");
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  await click("从第 3 页连续朗读原文");
  expect(api.synthesizeSpeech).toHaveBeenCalledWith(
    { text: "第3页原文。", revision: "saved" },
    expect.any(AbortSignal),
  );
  await click("停止朗读");
  expect(callsToSpeech()[0][1].aborted).toBe(true);
});

function mockClips() {
  vi.mocked(api.synthesizeSpeech).mockResolvedValue(new Blob(["sample"]));
  return mockAudio();
}

async function space(
  target: EventTarget = document.body,
  options: KeyboardEventInit = {},
) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: " ",
    code: "Space",
    ...options,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

it("handles plain Space across the reader, but ignores typing, dialogs, modifiers and repeat", async () => {
  const clips = mockClips();
  expect(await space()).toBe(false);
  await act(async () => handle.current!.read("选区。"));
  const pane = document.createElement("div");
  pane.className = "reading-pane";
  pane.innerHTML =
    '<section tabindex="0" data-translation-block="a"></section><input/><div contenteditable="true"><span></span></div><button></button>';
  host.append(pane);
  const paragraph = pane.querySelector("section")!;
  const otherKey = vi.fn();
  paragraph.addEventListener("keydown", otherKey);
  expect(await space(paragraph)).toBe(true);
  expect(otherKey).not.toHaveBeenCalled();
  expect(clips[0].paused).toBe(true);
  expect(await space(paragraph, { repeat: true })).toBe(true);
  for (const selector of ["input", "span", "button"])
    expect(await space(pane.querySelector(selector)!)).toBe(false);
  expect(await space(document.body, { shiftKey: true })).toBe(false);
  expect(await space(document.body, { isComposing: true })).toBe(false);
  expect(clips[0].paused).toBe(true);
  expect(await space(host.querySelector('[aria-label="朗读"]')!)).toBe(true);
  expect(clips[0].paused).toBe(false);
  await click("朗读设置");
  expect(await space()).toBe(false);
  expect(clips[0].paused).toBe(false);
  await click("取消");
  expect(clips[0].paused).toBe(false);
  await click("停止朗读");
  expect(await space()).toBe(false);
});

it("ignores background library detail sheets and hidden overlays when handling Space", async () => {
  const clips = mockClips();
  await act(async () => handle.current!.read("第一句。"));

  const hiddenLibrary = document.createElement("div");
  hiddenLibrary.style.display = "none";
  hiddenLibrary.innerHTML =
    '<div role="dialog" data-neoread-library-detail=""></div><div role="dialog"></div><div role="listbox"></div>';
  host.append(hiddenLibrary);

  expect(await space()).toBe(true);
  expect(clips[0].paused).toBe(true);

  const visibleDetail = document.createElement("div");
  visibleDetail.setAttribute("role", "dialog");
  visibleDetail.setAttribute("data-neoread-library-detail", "");
  host.append(visibleDetail);

  expect(await space()).toBe(true);
  expect(clips[0].paused).toBe(false);

  const visibleDialog = document.createElement("div");
  visibleDialog.setAttribute("role", "dialog");
  host.append(visibleDialog);

  expect(await space()).toBe(false);
  expect(clips[0].paused).toBe(false);

  visibleDialog.hidden = true;
  expect(await space()).toBe(true);
  expect(clips[0].paused).toBe(true);
});

it("pauses during synthesis and resumes at the same sentence", async () => {
  await act(async () => handle.current!.read("等我。"));
  expect(await space()).toBe(true);
  const calls = callsToSpeech();
  expect(calls[0][1].aborted).toBe(true);
  expect(await space()).toBe(true);
  expect(calls.map(([input]) => input.text)).toEqual(["等我。", "等我。"]);
});

it("keeps playing while settings are open or saved unchanged and stops on a saved model change", async () => {
  const clips = mockClips();
  await act(async () => handle.current!.read("第一句。第二句。第三句。"));
  const calls = callsToSpeech();
  await click("朗读设置");
  expect(clips[0].paused).toBe(false);
  expect(calls[1][1].aborted).toBe(false);
  await act(async () => clips[0].onended!());
  await click("保存");
  expect(clips[1].paused).toBe(false);
  expect(calls).toHaveLength(3);
  await click("朗读设置");
  vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce({
    ...config,
    model: "s2-pro",
    revision: "changed",
  });
  await click("保存");
  expect(clips[1].paused).toBe(true);
  expect(calls[2][1].aborted).toBe(true);
  expect(host.querySelector('[aria-label="停止朗读"]')).toBeNull();
});

function delayConfig(method: "speechConfig" | "saveSpeechConfig") {
  const task = deferred<SpeechConfig>();
  vi.mocked(api[method]).mockReturnValueOnce(task.promise);
  return task;
}

async function saveVoiceLater() {
  const save = delayConfig("saveSpeechConfig");
  await click("朗读设置");
  await editInput(voiceField, "new");
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith(
    expect.objectContaining({ voice: "new" }),
  );
  await click("朗读设置");
  return save;
}

const invalidDraft = () =>
  new RequestError("保存失败", undefined, undefined, 400);
const conflict = () => new RequestError("版本冲突", undefined, undefined, 409);

it.each([
  ["unchanged", "conflict"],
  ["nickname", "conflict"],
  ["unchanged", "success"],
  ["nickname", "success"],
])("holds at sentence end: %s, %s", async (draft, outcome) => {
  const clips = mockClips();
  const current = {
    ...config,
    voice: "ref",
    recent: [{ id: "ref", name: "原备注" }],
  };
  vi.mocked(api.speechConfig).mockResolvedValueOnce(current);
  await act(async () => handle.current!.read("甲。乙。丙。"));
  const calls = callsToSpeech();
  expect(calls.map(([input]) => input.text)).toEqual(["甲。", "乙。"]);
  const save = delayConfig("saveSpeechConfig");
  await click("朗读设置");
  if (draft === "nickname") {
    await editInput(nickname, "新备注");
  }
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledExactlyOnceWith(
    draft === "nickname"
      ? expect.objectContaining({ voice: "ref", voiceName: "新备注" })
      : expect.objectContaining({ voice: "ref" }),
  );
  if (draft === "unchanged") {
    expect(vi.mocked(api.saveSpeechConfig).mock.calls[0][0]).not.toHaveProperty(
      "voiceName",
    );
  }
  expect(clips[0].paused).toBe(false);
  await act(async () => clips[0].onended!());
  const duringSave = { clips: clips.length, calls: calls.length };
  await act(async () => {
    if (outcome === "conflict") {
      vi.mocked(api.speechConfig).mockResolvedValueOnce({
        ...current,
        revision: "v2",
        voice: "other",
      });
      save.reject(conflict());
    } else save.resolve(current);
  });
  expect(duringSave).toEqual({ clips: 1, calls: 2 });
  if (outcome === "conflict") {
    expect(api.speechConfig).toHaveBeenCalledTimes(2);
    expect(clips).toHaveLength(1);
    expect(calls).toHaveLength(2);
    await act(async () => handle.current!.read("丁。"));
    expect(calls[2][0]).toEqual({ text: "丁。", revision: "v2" });
  } else {
    expect(api.speechConfig).toHaveBeenCalledOnce();
    expect(clips).toHaveLength(2);
    expect(calls.map(([input]) => input.text)).toEqual([
      "甲。",
      "乙。",
      "丙。",
    ]);
  }
});

it.each([
  "conflict",
  "lost response",
  "same revision",
  "unavailable",
  "stop",
  "pause",
])(
  "checks the stored revision before releasing a held sentence: %s",
  async (action) => {
    const clips = mockClips();
    const calls = callsToSpeech();
    await act(async () => handle.current!.read("甲。乙。丙。"));
    const save = await saveVoiceLater();
    await act(async () => clips[0].onended!());
    const { resolve: finish, reject: fail } = delayConfig("speechConfig");
    await act(async () =>
      save.reject(
        action === "conflict" ? conflict() : new TypeError("offline"),
      ),
    );
    expect(api.speechConfig).toHaveBeenCalledTimes(2);
    expect(clips).toHaveLength(1);
    expect(calls).toHaveLength(2);
    if (action === "stop") await click("停止朗读");
    if (action === "pause") expect(await space()).toBe(true);
    const updated = { ...config, voice: "new", revision: "v2" };
    const unchanged = action === "same revision" || action === "pause";
    await act(async () => {
      if (action === "unavailable") fail(new TypeError("offline"));
      else finish(unchanged ? config : updated);
    });
    expect(api.saveSpeechConfig).toHaveBeenCalledOnce();
    expect(api.speechConfig).toHaveBeenCalledTimes(2);
    if (action === "pause") {
      expect(clips).toHaveLength(1);
      expect(calls).toHaveLength(2);
      expect(await space()).toBe(true);
    }
    if (unchanged) {
      expect(clips).toHaveLength(2);
      expect(calls.map(([input]) => input.text)).toEqual([
        "甲。",
        "乙。",
        "丙。",
      ]);
      expect(calls[2][0].revision).toBe(config.revision);
      return;
    }
    expect(clips).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(host.querySelector('[aria-label="停止朗读"]')).toBeNull();
    if (action === "unavailable") {
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "无法确认",
      );
      vi.mocked(api.speechConfig).mockResolvedValue(updated);
      await click("重试");
      expect(api.speechConfig).toHaveBeenCalledTimes(3);
      expect(calls).toHaveLength(2);
    } else {
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "重新开始",
      );
    }
    await act(async () => handle.current!.read("手动开始。"));
    expect(calls).toHaveLength(3);
    expect(calls[2][0]).toEqual({ text: "手动开始。", revision: "v2" });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  },
);

it("blocks new document playback and a pending preview during conflict recovery", async () => {
  mockClips();
  await openSettings();
  const { resolve: finish } = delayConfig("speechConfig");
  vi.mocked(api.saveSpeechConfig).mockRejectedValueOnce(conflict());
  await click("保存并试听");
  expect(api.speechConfig).toHaveBeenCalledTimes(2);
  await act(async () =>
    root.render(<ReadAloud key="next" ref={handle} pdf page={1} highlight />),
  );
  await act(async () => handle.current!.read("新文档。"));
  await act(async () => finish({ ...config, voice: "new", revision: "v2" }));
  expect(api.speechConfig).toHaveBeenCalledTimes(2);
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "重新开始",
  );
  await click("朗读选中内容");
  expect(api.synthesizeSpeech).toHaveBeenCalledExactlyOnceWith(
    { text: "新文档。", revision: "v2" },
    expect.any(AbortSignal),
  );
});

it("holds an unchanged draft on conflict and discards the stale settings form", async () => {
  const clips = mockClips();
  await act(async () => handle.current!.read("甲。乙。丙。"));
  await click("朗读设置");
  const { resolve: finish } = delayConfig("speechConfig");
  vi.mocked(api.saveSpeechConfig).mockRejectedValueOnce(conflict());
  await click("保存");
  await act(async () => clips[0].onended!());
  expect(clips).toHaveLength(1);
  expect(api.synthesizeSpeech).toHaveBeenCalledTimes(2);
  const baseUrl = "https://other.example.org";
  await act(async () => finish({ ...config, baseUrl, revision: "v2" }));
  expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  await click("朗读设置");
  expect(
    document.querySelector<HTMLInputElement>(
      `input[placeholder="${config.baseUrl}"]`,
    )?.value,
  ).toBe(baseUrl);
  expect(api.synthesizeSpeech).toHaveBeenCalledTimes(2);
});

it.each(["voice", "failed", "pause", "stop", "model"])(
  "holds the next paragraph until a pending save settles: %s",
  async (action) => {
    const clips = mockClips();
    const mark = vi.fn();
    const reader = {
      getPageCount: () => 1,
      getSpeechPage: async () => [
        { blockId: "a", text: "甲。" },
        { blockId: "b", text: "乙。" },
        { blockId: "c", text: "丙。" },
      ],
      setSpeechParagraph: mark,
    } as unknown as ReaderAdapter;
    await renderDock({ reader, highlight: false });
    const first = { side: "translation" as const, page: 1, blockId: "a" };
    await act(async () => handle.current!.read(first));
    const save = await saveVoiceLater();
    const calls = callsToSpeech();
    expect(clips[0].paused).toBe(false);
    expect(calls.map(([input]) => input.text)).toEqual(["甲。", "乙。"]);
    const revision = action === "failed" ? config.revision : "v2";
    vi.mocked(api.synthesizeSpeech).mockImplementation(async (input) => {
      if (input.revision !== revision) throw new Error("409");
      return new Blob(["sample"]);
    });
    await act(async () => clips[0].onended!());
    expect(clips).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(mark).toHaveBeenCalledExactlyOnceWith(first);
    if (action === "pause") expect(await space()).toBe(true);
    if (action === "stop") await click("停止朗读");
    await act(async () => {
      if (action === "failed") save.reject(invalidDraft());
      else
        save.resolve({
          ...config,
          voice: "new",
          revision,
          model: action === "model" ? "s2-pro" : config.model,
        });
    });
    if (action === "stop" || action === "model") {
      expect(clips).toHaveLength(1);
      expect(calls).toHaveLength(2);
      expect(mark).toHaveBeenLastCalledWith();
      return;
    }
    if (action === "pause") {
      expect(clips).toHaveLength(1);
      expect(calls).toHaveLength(2);
      expect(await space()).toBe(true);
    }
    expect(clips).toHaveLength(2);
    expect(mark).toHaveBeenLastCalledWith({ ...first, blockId: "b" });
    expect(calls.slice(-2).map(([input]) => input)).toEqual([
      { text: "乙。", revision },
      { text: "丙。", revision },
    ]);
    expect(calls).toHaveLength(action === "failed" ? 3 : 4);
    await act(async () => clips[1].onended!());
    expect(mark).toHaveBeenLastCalledWith({ ...first, blockId: "c" });
    expect(clips).toHaveLength(3);
  },
);

it.each(["before", "after", "exit", "service", "failure"])(
  "shares a pending save with the next document, not the old playback: %s",
  async (action) => {
    const clips = mockClips();
    await act(async () => handle.current!.read("旧文档。"));
    const save = await saveVoiceLater();
    await act(async () =>
      root.render(<ReadAloud key="b" ref={handle} pdf page={1} highlight />),
    );
    await click("朗读");
    const read = () => act(async () => handle.current!.read("新文档。"));
    if (action !== "after") await read();
    if (action === "exit") await click("退出朗读模式");
    const updated = {
      ...config,
      revision: "v2",
      voice: "new",
      baseUrl:
        action === "service" ? "https://other.example.org" : config.baseUrl,
    };
    const calls = callsToSpeech();
    const beforeSave = calls.length;
    await act(async () => {
      if (action === "failure") save.reject(invalidDraft());
      else {
        vi.mocked(api.speechConfig).mockResolvedValue(updated);
        save.resolve(updated);
      }
    });
    expect(beforeSave).toBe(1);
    expect(clips[0].paused).toBe(true);
    if (action !== "before") expect(calls).toHaveLength(1);
    if (action === "exit") {
      expect(host.querySelector(".speech-controls")).toBeNull();
      return;
    }
    if (action === "failure") {
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(
        "保存失败",
      );
      await click("重试");
    }
    if (action !== "before") await read();
    expect(calls.map(([input]) => input)).toEqual([
      { text: "旧文档。", revision: config.revision },
      {
        text: "新文档。",
        revision: action === "failure" ? config.revision : "v2",
      },
    ]);
    expect(clips).toHaveLength(2);
  },
);

it.each(["paragraph", "stop", "view", "cancel pending", "model"])(
  "synchronizes a slow save independently of playback: %s",
  async (action) => {
    const clips = mockClips();
    const reader = {
      getPageCount: () => 1,
      getSpeechPage: async () => [{ blockId: "next", text: "新段。" }],
      setSpeechParagraph: vi.fn(),
    } as unknown as ReaderAdapter;
    const renderView = (view: string) =>
      renderDock({ reader, view, highlight: false });
    await renderView("source");
    const { resolve: finish } = delayConfig("saveSpeechConfig");
    const next = () =>
      handle.current!.read({ side: "source", page: 1, blockId: "next" });
    const calls = callsToSpeech();
    await act(async () => handle.current!.read("旧段。"));
    await click("朗读设置");
    await click("保存");
    expect(api.saveSpeechConfig).toHaveBeenCalledOnce();
    await click("朗读设置");
    if (action === "view") await renderView("parallel");
    else if (action === "stop") await click("停止朗读");
    else await act(async () => next());
    expect(clips[0].paused).toBe(true);
    expect(calls).toHaveLength(1);
    if (action === "cancel pending") await click("退出朗读模式");
    await act(async () =>
      finish({
        ...config,
        revision: "v2",
        voice: "new",
        model: action === "model" ? "s2-pro" : config.model,
      }),
    );
    if (action !== "paragraph") {
      expect(calls).toHaveLength(1);
      expect(clips).toHaveLength(1);
      if (action === "cancel pending") {
        expect(host.querySelector(".speech-controls")).toBeNull();
        return;
      }
      await act(async () => next());
    }
    expect(calls.map(([input]) => input)).toEqual([
      { text: "旧段。", revision: "saved" },
      { text: "新段。", revision: "v2" },
    ]);
    expect(clips).toHaveLength(2);
  },
);

it("discards a delayed preview on dismissal but retains the saved configuration", async () => {
  const { resolve: finish } = delayConfig("saveSpeechConfig");
  await openSettings();
  await click("保存并试听");
  await click("朗读设置");
  await act(async () => finish({ ...config, revision: "v2" }));
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  await click("从第 3 页连续朗读原文");
  expect(callsToSpeech()[0][0].revision).toBe("v2");
});

it("keeps playback and the last good revision when saving fails", async () => {
  const clips = mockClips();
  vi.mocked(api.saveSpeechConfig).mockRejectedValueOnce(invalidDraft());
  await act(async () => handle.current!.read("正在读。"));
  await click("朗读设置");
  await click("保存");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "保存失败",
  );
  expect(api.speechConfig).toHaveBeenCalledOnce();
  expect(clips[0].paused).toBe(false);
  await click("取消");
  await act(async () => handle.current!.read("新段。"));
  expect(callsToSpeech().at(-1)?.[0]).toEqual({
    text: "新段。",
    revision: "saved",
  });
});

it("keeps playback out of popovers, records the advancing block and exits cleanly", async () => {
  const clips = mockClips();
  const mark = vi.fn();
  const reader = {
    getPageCount: () => 3,
    setSpeechParagraph: mark,
    getSpeechPage: async () => [
      { blockId: "before", text: "跳过。" },
      { blockId: "first", text: "这是私密译文。" },
      { blockId: "next", text: "下一段译文。" },
    ],
  } as unknown as ReaderAdapter;
  const anchor = { side: "translation" as const, page: 3, blockId: "first" };
  await renderDock({ reader, page: 1 });
  await click("朗读");
  await act(async () => handle.current!.read(anchor));
  expect(mark).toHaveBeenCalledExactlyOnceWith(anchor);
  expect(document.body.textContent).not.toContain("这是私密译文");
  expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  await act(async () => clips[0].onended!());
  const next = { ...anchor, blockId: "next" };
  expect(mark).toHaveBeenLastCalledWith(next);
  await act(async () => handle.current!.read(next));
  expect(clips[1].paused).toBe(true);
  await act(async () => handle.current!.read(next));
  expect(clips[1].paused).toBe(false);
  expect(api.synthesizeSpeech).toHaveBeenCalledTimes(2);
  await click("退出朗读模式");
  expect(mark).toHaveBeenLastCalledWith();
  expect(clips[1].paused).toBe(true);
  expect(document.querySelector(".speech-controls")).toBeNull();
});

it.each(["exit", "view change", "layout replacement"])(
  "ignores a late selection request after %s",
  async (action) => {
    const reader = {} as ReaderAdapter;
    const renderView = (view: string, layoutRevision = "old") =>
      renderDock({ reader, view, layoutRevision });
    await renderView("source");
    const { resolve: finish } = delayConfig("speechConfig");
    await act(async () => handle.current!.read("不可发送。"));
    if (action === "exit") await click("朗读");
    else if (action === "layout replacement") await renderView("source", "new");
    else await renderView("parallel");
    await act(async () => finish(config));
    expect(api.synthesizeSpeech).not.toHaveBeenCalled();
    expect(document.querySelector(".speech-controls")).toBeNull();
  },
);

it("cancels audio on mode change but keeps a configured dock available", async () => {
  const reader = {} as ReaderAdapter;
  const renderView = (view: string, layoutRevision = "old") =>
    renderDock({ reader, view, layoutRevision });
  await renderView("source");
  await act(async () => handle.current!.read("原文选区。"));
  const signal = callsToSpeech()[0][1];
  expect(signal.aborted).toBe(false);
  await renderView("parallel");
  expect(signal.aborted).toBe(true);
  expect(document.querySelector(".speech-controls")).not.toBeNull();
  expect(document.querySelector('[aria-label="停止朗读"]')).toBeNull();
  expect(document.querySelector('[aria-label="朗读选中内容"]')).toBeNull();
});

it("preserves a saved credential without loading it into the password input and only previews the test sentence", async () => {
  await openSettings();
  expect(
    document.querySelector<HTMLInputElement>('input[type="password"]')!.value,
  ).toBe("");
  await click("保存并试听");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith({
    provider: "fish",
    baseUrl: config.baseUrl,
    model: config.model,
    voice: "",
    revision: "saved",
  });
  expect(api.synthesizeSpeech).toHaveBeenCalledWith(
    { text: "你好，这是朗读试听。", revision: "saved" },
    expect.any(AbortSignal),
  );
});

const voiceField = 'input[aria-label="音色 ID"]';
const nickname = 'input[aria-label="音色备注（可选）"]';
const inputValue = (selector: string) =>
  document.querySelector<HTMLInputElement>(selector)!.value;
const modelValue = () =>
  document.querySelector('[aria-label="朗读模型"] [data-slot="select-value"]')
    ?.textContent;

it("keeps Fish presets offline and applies a typed voice on the next sentence", async () => {
  const clips = mockClips();
  vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce({
    ...config,
    voice: "ref-8",
    revision: "voice2",
    recent: [{ id: "ref-8", name: "小明" }],
  });
  await act(async () => handle.current!.read("第一句。第二句。"));
  await click("朗读设置");
  expect(modelValue()).toBe("s3-pro");
  expect(inputValue(voiceField)).toBe("");
  expect(document.body.textContent).toContain("内置预设");
  await editInput(voiceField, "ref-8");
  await editInput(nickname, "小明");
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith(
    expect.objectContaining({ voice: "ref-8", voiceName: "小明" }),
  );
  expect(clips[0].paused).toBe(false);
  expect(callsToSpeech().at(-1)?.[0]).toEqual({
    text: "第二句。",
    revision: "voice2",
  });
  await click("朗读设置");
  expect(inputValue(voiceField)).toBe("ref-8");
  await chooseOption("s3-pro-free", "朗读模型");
  await click("取消");
  expect(clips[0].paused).toBe(false);
  expect(api.speechModels).not.toHaveBeenCalled();
});

it("resets the ID, nickname, history, model and key only on a real endpoint change", async () => {
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    voice: "private-voice",
    model: "private-model",
    recent: [{ id: "private-voice", name: "旧音色" }],
  });
  await openSettings();
  const address = `input[placeholder="${config.baseUrl}"]`;
  await editInput(address, ` ${config.baseUrl}/ `);
  expect(inputValue(voiceField)).toBe("private-voice");
  expect(inputValue(nickname)).toBe("旧音色");
  expect(modelValue()).toBe("private-model");
  await editInput('input[type="password"]', "test-key");
  await editInput(address, "https://new.example.org");
  expect(inputValue(voiceField)).toBe("");
  expect(inputValue('input[type="password"]')).toBe("");
  expect(document.querySelector(nickname)).toBeNull();
  expect(document.querySelector('[aria-label="最近使用"]')).toBeNull();
  expect(modelValue()).toBe("s3-pro");
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith({
    provider: "fish",
    model: "s3-pro",
    voice: "",
    revision: "saved",
    baseUrl: "https://new.example.org",
  });
});

it("recalls only personal IDs and lets the user clear a nickname", async () => {
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    voice: "id-1",
    recent: [
      { id: "id-1", name: "我的音色" },
      { id: "id-2", name: "故事" },
    ],
  });
  await openSettings();
  expect(inputValue(nickname)).toBe("我的音色");
  await chooseOption("故事", "最近使用");
  expect(inputValue(voiceField)).toBe("id-2");
  expect(inputValue(nickname)).toBe("故事");
  await editInput(nickname, "");
  vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce({
    ...config,
    voice: "id-2",
    recent: [{ id: "id-2" }],
  });
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith(
    expect.objectContaining({ voice: "id-2", voiceName: "" }),
  );
  await click("朗读设置");
  expect(inputValue(nickname)).toBe("");
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
});

it.each(["OpenAI 兼容", "ElevenLabs", "Kokoro（本机）"])(
  "auto-fills only the model and requires a typed voice for %s",
  async (service) => {
    const legacy = {
      models: [{ id: "live-tts" }],
      voices: [{ id: "unwanted" }],
    };
    vi.mocked(api.speechModels).mockResolvedValueOnce(legacy);
    await openSettings();
    await chooseOption(service);
    if (service !== "Kokoro（本机）") {
      expect(api.speechModels).not.toHaveBeenCalled();
      await editInput('input[type="password"]', "test-key");
    }
    expect(api.speechModels).toHaveBeenCalledOnce();
    expect(modelValue()).toBe("live-tts");
    expect(inputValue(voiceField)).toBe("");
    expect(document.body.textContent).not.toContain("unwanted");
    await click("保存");
    await click("保存并试听");
    expect(api.saveSpeechConfig).not.toHaveBeenCalled();
    await editInput(voiceField, "mine");
    await click("保存");
    expect(api.saveSpeechConfig).toHaveBeenCalledWith(
      expect.objectContaining({ model: "live-tts", voice: "mine" }),
    );
    expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  },
);

it("discards old models and ignores a late refresh after switching providers", async () => {
  const late = deferred<{ models: { id: string }[] }>();
  vi.mocked(api.speechModels)
    .mockResolvedValueOnce({ models: [{ id: "local-tts" }] })
    .mockReturnValueOnce(late.promise);
  await openSettings();
  await chooseOption("Kokoro（本机）");
  expect(modelValue()).toBe("local-tts");
  await editInput(voiceField, "my-local-voice");
  await click("刷新模型");
  await click("保存");
  expect(api.saveSpeechConfig).not.toHaveBeenCalled();
  await chooseOption("Fish Audio");
  expect(vi.mocked(api.speechModels).mock.calls[1][1].aborted).toBe(true);
  await act(async () => late.resolve({ models: [{ id: "stale-tts" }] }));
  expect(modelValue()).toBe("s3-pro");
  expect(inputValue(voiceField)).toBe("");
});

it("falls back to presets and respects a manual model on refresh", async () => {
  vi.mocked(api.speechModels)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ models: [{ id: "online-tts" }] });
  await openSettings();
  await chooseOption("Kokoro（本机）");
  expect(document.body.textContent).toContain("未获取，显示预设");
  expect(modelValue()).toBe("kokoro");
  await click("手动输入模型名");
  await editInput('input[aria-label="手动输入模型名"]', "manual-tts");
  await editInput(voiceField, "manual-voice");
  await click("刷新模型");
  expect(document.body.textContent).toContain("未在本次服务列表中");
  await click("返回列表");
  expect(modelValue()).toBe("manual-tts");
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith(
    expect.objectContaining({ model: "manual-tts", voice: "manual-voice" }),
  );
});

it("can switch directly from the last provider back to the first", async () => {
  await openSettings();
  await chooseOption("Kokoro（本机）");
  await chooseOption("Fish Audio");
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "fish", baseUrl: config.baseUrl }),
  );
});

it("shows setup on the first selection and never reads it just because the user saved", async () => {
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    hasKey: false,
    revision: "",
  });
  await act(async () => handle.current!.read("未确认前不要发送"));
  expect(document.querySelector('input[type="password"]')).not.toBeNull();
  await click("保存");
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  await click("朗读选中内容");
  expect(api.synthesizeSpeech).toHaveBeenCalledWith(
    { text: "未确认前不要发送", revision: "saved" },
    expect.any(AbortSignal),
  );
});

it.each([
  ["macOS 系统语音", "macos", "", "", ""],
  ["Windows 系统语音", "windows", "", "", ""],
  ["Piper（本机）", "piper", "http://127.0.0.1:5000/synthesize", "", ""],
  [
    "Kokoro（本机）",
    "kokoro",
    "http://127.0.0.1:8880/v1",
    "kokoro",
    "af_heart",
  ],
])(
  "switches to %s without forwarding a cloud key",
  async (label, provider, baseUrl, model, voice) => {
    vi.stubGlobal("neoreadDesktop", {
      platform: provider === "windows" ? "win32" : "darwin",
    });
    await openSettings();
    await chooseOption(label);
    if (voice) await editInput(voiceField, voice);
    else expect(api.speechModels).not.toHaveBeenCalled();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    await click("保存");
    expect(api.saveSpeechConfig).toHaveBeenCalledExactlyOnceWith({
      provider,
      baseUrl,
      model,
      voice,
      revision: "saved",
    });
    expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  },
);

it.each([
  ["win32", ["Windows 系统语音"]],
  ["darwin", ["macOS 系统语音"]],
  ["linux", []],
] as const)("offers only native voices on %s", async (platform, labels) => {
  vi.stubGlobal("neoreadDesktop", { platform });
  await openSettings();
  await click("朗读服务");
  expect(
    [...document.querySelectorAll('[role="option"]')]
      .map((option) => option.textContent)
      .filter((name) => name?.includes("系统语音")),
  ).toEqual(labels);
});

it("requires confirmation before switching a migrated Mac library to Windows speech", async () => {
  vi.stubGlobal("neoreadDesktop", { platform: "win32" });
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    provider: "macos",
    baseUrl: "",
    model: "",
    voice: "Tingting",
    hasKey: false,
  });
  await act(async () => handle.current!.read("先确认语音。"));
  expect(
    document.querySelector('[aria-label="朗读服务"] [data-slot="select-value"]')
      ?.textContent,
  ).toBe("Windows 系统语音");
  expect(inputValue('input[aria-label="音色名称（可选）"]')).toBe("");
  expect(api.speechModels).not.toHaveBeenCalled();
  expect(api.saveSpeechConfig).not.toHaveBeenCalled();
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
});

it("previews a named Windows voice without a URL, model, catalog or cloud key", async () => {
  vi.stubGlobal("neoreadDesktop", { platform: "win32" });
  const voice = "Microsoft Huihui Desktop";
  const saved = {
    provider: "windows" as const,
    voice,
    baseUrl: "",
    model: "",
    revision: "native",
    hasKey: false,
  };
  vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce(saved);
  await openSettings();
  await editInput('input[type="password"]', "cloud-draft");
  await chooseOption("Windows 系统语音");
  expect(document.body.textContent).not.toMatch(
    /API 地址|API Key|朗读模型|Tingting/,
  );
  const field = 'input[aria-label="音色名称（可选）"]';
  expect(inputValue(field)).toBe("");
  await editInput(field, voice);
  await click("保存并试听");
  expect(api.speechModels).not.toHaveBeenCalled();
  expect(api.saveSpeechConfig).toHaveBeenCalledExactlyOnceWith({
    provider: "windows",
    voice,
    baseUrl: "",
    model: "",
    revision: "saved",
  });
  expect(api.synthesizeSpeech).toHaveBeenCalledExactlyOnceWith(
    { text: "你好，这是朗读试听。", revision: "native" },
    expect.any(AbortSignal),
  );
});

it("restores a previous API profile using the current revision without exposing its key", async () => {
  const profile = {
    ...config,
    provider: "elevenlabs" as const,
    baseUrl: "https://api.elevenlabs.io",
    model: "eleven_multilingual_v2",
    voice: "voice_1",
    revision: "old",
  };
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    profiles: { elevenlabs: profile },
  });
  vi.mocked(api.speechModels).mockResolvedValueOnce({
    models: [{ id: "other-model" }],
  });
  await openSettings();
  await chooseOption("ElevenLabs");
  expect(modelValue()).toBe(profile.model);
  expect(document.body.textContent).toContain("未在本次服务列表中");
  const secret = document.querySelector<HTMLInputElement>(
    'input[type="password"]',
  )!;
  expect(secret.value).toBe("");
  expect(secret.placeholder).toBe("已保存，留空保留");
  await click("保存");
  expect(api.saveSpeechConfig).toHaveBeenCalledExactlyOnceWith({
    provider: "elevenlabs",
    baseUrl: profile.baseUrl,
    model: profile.model,
    voice: profile.voice,
    revision: "saved",
  });
});

it("only lists returned models and clears the notice after choosing one", async () => {
  vi.mocked(api.speechModels).mockResolvedValueOnce({
    models: [{ id: "live" }],
  });
  await openSettings();
  await chooseOption("Kokoro（本机）");
  await click("手动输入模型名");
  await editInput('input[aria-label="手动输入模型名"]', "mine");
  await click("返回列表");
  await click("朗读模型");
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  const live = options.find((item) => item.textContent === "live")!;
  expect(live.closest('[role="listbox"]')?.textContent).toBe("live");
  await act(async () => {
    live.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    live.click();
  });
  expect(modelValue()).toBe("live");
  expect(document.body.textContent).not.toContain("未在本次服务列表中");
  expect(document.body.textContent).toContain("服务列表");
});

it("keeps open read-aloud settings when the PDF reader first becomes ready, but closes when replaced", async () => {
  const freshHost = document.createElement("div");
  document.body.append(freshHost);
  const freshRoot = createRoot(freshHost);
  const freshHandle = createRef<ReadAloudHandle>();
  const firstReader = {
    getSpeechPage: async () => [{ text: "第一句。" }],
    getPageCount: () => 1,
  } as unknown as ReaderAdapter;
  const secondReader = {
    getSpeechPage: async () => [{ text: "第二句。" }],
    getPageCount: () => 1,
  } as unknown as ReaderAdapter;
  try {
    await act(async () =>
      freshRoot.render(
        <ReadAloud ref={freshHandle} pdf page={1} highlight reader={undefined} />,
      ),
    );
    const toggle = freshHost.querySelector<HTMLButtonElement>(
      '[aria-label="朗读"]',
    )!;
    await act(async () => toggle.click());
    const settingsButton = freshHost.querySelector<HTMLButtonElement>(
      '[aria-label="朗读设置"]',
    )!;
    await act(async () => settingsButton.click());
    await editInput(voiceField, "unsaved-voice");
    expect(inputValue(voiceField)).toBe("unsaved-voice");

    await act(async () =>
      freshRoot.render(
        <ReadAloud
          ref={freshHandle}
          pdf
          page={1}
          highlight
          reader={firstReader}
        />,
      ),
    );
    expect(inputValue(voiceField)).toBe("unsaved-voice");

    await act(async () =>
      freshRoot.render(
        <ReadAloud
          ref={freshHandle}
          pdf
          page={1}
          highlight
          reader={secondReader}
        />,
      ),
    );
    expect(freshHost.querySelector(".speech-controls")).toBeNull();
  } finally {
    await act(async () => freshRoot.unmount());
    freshHost.remove();
  }
});

it("pauses without closing when the tab becomes inactive and resumes on return", async () => {
  const clips = mockClips();
  const reader = {
    getSpeechPage: async () => [{ blockId: "b1", text: "第一句。第二句。" }],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  await renderDock({ active: true, reader, page: 1 });
  await click("朗读");
  await click("从第 1 页连续朗读原文");
  expect(clips[0].paused).toBe(false);

  await renderDock({ active: false, reader, page: 1 });
  expect(clips[0].paused).toBe(true);
  expect(host.querySelector(".speech-controls")).not.toBeNull();
  expect(await space()).toBe(false);
  expect(clips[0].paused).toBe(true);

  await renderDock({ active: true, reader, page: 1 });
  expect(await space()).toBe(true);
  expect(clips[0].paused).toBe(false);
});

it("persists speed and continuous PDF progress, resuming at the saved sentence or falling back to page", async () => {
  const clips = mockClips();
  const onRateChange = vi.fn();
  const onProgressChange = vi.fn();
  const reader = {
    getSpeechPage: async (page: number) =>
      page === 2
        ? [
            { blockId: "b1", text: "首段。" },
            { blockId: "b2", text: "第一句。第二句。第三句。" },
          ]
        : [{ blockId: "p1", text: "首页。" }],
    getPageCount: () => 3,
    getLocation: () => ({ type: "pdf", page: 2 }),
    goTo: vi.fn(async () => {}),
  } as unknown as ReaderAdapter;

  await renderDock({
    reader,
    page: 2,
    rate: 1.5,
    onRateChange,
    onProgressChange,
  });
  await click("朗读");
  await click("从第 2 页连续朗读原文");
  expect(clips[0].playbackRate).toBe(1.5);
  expect(onProgressChange).toHaveBeenLastCalledWith({
    page: 2,
    side: "source",
    blockId: "b1",
    skipMath: true,
  });
  await act(async () => clips[0].onended!());
  await act(async () => clips[1].onended!());
  expect(onProgressChange).toHaveBeenLastCalledWith({
    page: 2,
    side: "source",
    blockId: "b2",
    sentence: 1,
    skipMath: true,
  });

  // Selection and preview speech must not overwrite continuous PDF progress.
  onProgressChange.mockClear();
  await act(async () => handle.current!.read("只是选区。"));
  expect(onProgressChange).not.toHaveBeenCalled();

  await chooseOption("1.25×", "播放速度");
  expect(onRateChange).toHaveBeenCalledWith(1.25);

  await click("退出朗读模式");
  vi.mocked(api.synthesizeSpeech).mockClear();
  await renderDock({
    reader,
    page: 1,
    rate: 1.25,
    onRateChange,
    progress: {
      page: 2,
      side: "source",
      blockId: "b2",
      sentence: 1,
      skipMath: true,
    },
    onProgressChange,
  });
  await click("朗读");
  await click("继续第 2 页原文");
  expect(callsToSpeech()[0][0].text).toBe("第二句。");

  await click("退出朗读模式");
  vi.mocked(api.synthesizeSpeech).mockClear();
  await renderDock({
    reader,
    page: 1,
    rate: 1.25,
    onRateChange,
    progress: {
      page: 2,
      side: "source",
      blockId: "missing",
      sentence: 2,
      skipMath: true,
    },
    onProgressChange,
  });
  await click("朗读");
  await click("继续第 2 页原文");
  expect(callsToSpeech()[0][0].text).toBe("首段。");
});

it("cancels stale auto-play when leaving during config load and does not close on re-clicking the same paragraph", async () => {
  const clips = mockClips();
  const pendingConfig = deferred<SpeechConfig>();
  vi.mocked(api.speechConfig).mockReturnValueOnce(pendingConfig.promise);
  const reader = {
    getSpeechPage: async () => [{ blockId: "b1", text: "第一句。" }],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  await renderDock({ active: true, reader, page: 1 });
  const anchor = { side: "source" as const, page: 1, blockId: "b1" };
  let loadPromise!: Promise<void>;
  await act(async () => {
    loadPromise = Promise.resolve(handle.current!.read(anchor));
  });
  await renderDock({ active: false, reader, page: 1 });
  await renderDock({ active: true, reader, page: 1 });
  await act(async () => {
    pendingConfig.resolve(config);
    await loadPromise;
  });
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  expect(host.querySelector(".speech-controls")).not.toBeNull();
  await act(async () => handle.current!.read(anchor));
  expect(api.synthesizeSpeech).toHaveBeenCalledTimes(1);
  expect(clips[0].paused).toBe(false);
});

it("preserves playback errors across tab switches without converting them to paused", async () => {
  vi.mocked(api.synthesizeSpeech).mockRejectedValueOnce(
    new RequestError("服务不可用", undefined, undefined, 503),
  );
  const reader = {
    getSpeechPage: async () => [{ blockId: "b1", text: "第一句。" }],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  await renderDock({ active: true, reader, page: 1 });
  await click("朗读");
  await click("从第 1 页连续朗读原文");
  expect(host.textContent).toContain("服务不可用");

  await renderDock({ active: false, reader, page: 1 });
  await renderDock({ active: true, reader, page: 1 });
  expect(host.textContent).toContain("服务不可用");
  expect(await space()).toBe(false);
  expect(api.synthesizeSpeech).toHaveBeenCalledTimes(1);

  const clips = mockClips();
  await click("重试");
  expect(clips[0].paused).toBe(false);
});

it("syncs saved speech config revisions across open tabs and stops tabs on service change", async () => {
  const clips = mockClips();
  const secondHost = document.createElement("div");
  document.body.append(secondHost);
  const secondRoot = createRoot(secondHost);
  const secondHandle = createRef<ReadAloudHandle>();
  const readerA = {
    getSpeechPage: async () => [{ blockId: "a1", text: "甲句。乙句。丙句。" }],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  const readerB = {
    getSpeechPage: async () => [{ blockId: "b1", text: "丁句。" }],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  try {
    await renderDock({ active: true, reader: readerA, page: 1 });
    await act(async () =>
      secondRoot.render(
        <ReadAloud ref={secondHandle} active={false} pdf page={1} highlight reader={readerB} />,
      ),
    );
    await click("朗读");
    await click("从第 1 页连续朗读原文");
    expect(clips[0].paused).toBe(false);

    // Switch to Tab B and save a new voice (same provider, new revision v2).
    await renderDock({ active: false, reader: readerA, page: 1 });
    await act(async () =>
      secondRoot.render(
        <ReadAloud ref={secondHandle} active pdf page={1} highlight reader={readerB} />,
      ),
    );
    const v2: SpeechConfig = { ...config, voice: "voice-v2", revision: "v2" };
    vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce(v2);
    await act(async () =>
      secondHost.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await act(async () =>
      secondHost.querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!.click(),
    );
    await editInput(voiceField, "voice-v2");
    await click("保存");

    // Switch back to Tab A: next sentence must use revision v2, not stale "saved".
    vi.mocked(api.synthesizeSpeech).mockClear();
    await act(async () =>
      secondRoot.render(
        <ReadAloud ref={secondHandle} active={false} pdf page={1} highlight reader={readerB} />,
      ),
    );
    await renderDock({ active: true, reader: readerA, page: 1 });
    await click("继续");
    expect(callsToSpeech()[0][0]).toEqual({ text: "乙句。", revision: "v2" });

    // Switch to Tab B and change provider -> Tab A stops its active player.
    await renderDock({ active: false, reader: readerA, page: 1 });
    await act(async () =>
      secondRoot.render(
        <ReadAloud ref={secondHandle} active pdf page={1} highlight reader={readerB} />,
      ),
    );
    const v3: SpeechConfig = {
      ...v2,
      provider: "kokoro",
      baseUrl: "http://127.0.0.1:8880/v1",
      model: "kokoro",
      voice: "af_heart",
      revision: "v3",
    };
    vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce(v3);
    await act(async () =>
      secondHost.querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!.click(),
    );
    await chooseOption("Kokoro（本机）");
    await editInput(voiceField, "af_heart");
    await click("保存");

    await renderDock({ active: true, reader: readerA, page: 1 });
    expect(host.querySelector('[aria-label="继续"]')).toBeNull();
    expect(host.textContent).toContain("Kokoro（本机）");
  } finally {
    await act(async () => secondRoot.unmount());
    secondHost.remove();
  }
});

it("uses the latest rate after async config load and resets sentence progress when skipMath changes", async () => {
  const clips = mockClips();
  const pendingConfig = deferred<SpeechConfig>();
  vi.mocked(api.speechConfig).mockReturnValueOnce(pendingConfig.promise);
  const reader = {
    getSpeechPage: async (_page: number, skipMath: boolean) => [
      {
        blockId: "b1",
        text: skipMath ? "第一句。第二句。" : "公式 $x=1$。第一句。第二句。",
      },
    ],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;

  await renderDock({ reader, page: 1, rate: 1, onRateChange: vi.fn(), skipMath: false });
  await act(async () => {
    void handle.current!.read({ side: "source", page: 1, blockId: "b1" });
  });
  await renderDock({ reader, page: 1, rate: 1.5, onRateChange: vi.fn(), skipMath: false });
  await act(async () => pendingConfig.resolve(config));
  expect(clips[0].playbackRate).toBe(1.5);

  // Toggling skipMath stops the old player/iterator and clears cached sentences.
  await renderDock({
    reader,
    page: 1,
    rate: 1.5,
    onRateChange: vi.fn(),
    skipMath: true,
    progress: { page: 1, side: "source", blockId: "b1", sentence: 1, skipMath: false },
  });
  expect(clips[0].paused).toBe(true);
  vi.mocked(api.synthesizeSpeech).mockClear();
  await click("继续第 1 页原文");
  // Mismatched skipMath restarts at the beginning of b1 instead of skipping into sentence 1.
  expect(callsToSpeech()[0][0].text).toBe("第一句。");
});

it("resumes unparsed page sentences after parsing, handles mixed blocks, and hides out-of-range progress", async () => {
  mockClips();
  const parsedReader = {
    getSpeechPage: async () => [
      { blockId: "b1", text: "甲。乙。" },
      { blockId: "b2", text: "丙。丁。" },
    ],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  await renderDock({
    reader: parsedReader,
    page: 1,
    progress: { page: 1, side: "source", sentence: 2, skipMath: true },
  });
  await click("朗读");
  await click("继续第 1 页原文");
  expect(callsToSpeech()[0][0].text).toBe("丙。");

  await click("退出朗读模式");
  vi.mocked(api.synthesizeSpeech).mockClear();
  const mixedProgress = vi.fn();
  const mixedReader = {
    getSpeechPage: async () => [
      { blockId: "b1", text: "甲。乙。" },
      { text: "丙。丁。" },
    ],
    getPageCount: () => 1,
    getLocation: () => ({ type: "pdf", page: 1 }),
  } as unknown as ReaderAdapter;
  await renderDock({
    reader: mixedReader,
    page: 1,
    progress: { page: 1, side: "source", sentence: 3, skipMath: true },
    onProgressChange: mixedProgress,
  });
  await click("朗读");
  await click("继续第 1 页原文");
  expect(callsToSpeech()[0][0].text).toBe("丁。");
  expect(mixedProgress).not.toHaveBeenCalled();

  await click("退出朗读模式");
  await renderDock({
    reader: parsedReader,
    page: 1,
    progress: { page: 99, side: "source", blockId: "old", sentence: 2, skipMath: true },
  });
  await click("朗读");
  expect(host.querySelector('[aria-label="继续第 99 页原文"]')).toBeNull();
});

it("binds saved progress to layoutRevision and restarts at page start when re-parsed IDs are reused", async () => {
  const clips = mockClips();
  const onProgressChange = vi.fn();
  const oldReader = {
    getSpeechPage: async (page: number) =>
      page === 2
        ? [
            { blockId: "p2-b1", text: "旧首段。" },
            { blockId: "p2-b2", text: "旧二段首句。旧二段次句。" },
          ]
        : [{ blockId: "p1-b1", text: "第一页。" }],
    getPageCount: () => 2,
    getLocation: () => ({ type: "pdf", page: 2 }),
    goTo: vi.fn(async () => {}),
  } as unknown as ReaderAdapter;

  await renderDock({
    reader: oldReader,
    page: 2,
    layoutRevision: "rev-1",
    onProgressChange,
  });
  await click("朗读");
  await click("从第 2 页连续朗读原文");
  await act(async () => clips[0].onended!());
  await act(async () => clips[1].onended!());
  const saved = {
    page: 2,
    side: "source" as const,
    blockId: "p2-b2",
    sentence: 1,
    skipMath: true,
    layoutRevision: "rev-1",
  };
  expect(onProgressChange).toHaveBeenLastCalledWith(saved);

  // Same layoutRevision still resumes at the saved block and sentence.
  await click("退出朗读模式");
  vi.mocked(api.synthesizeSpeech).mockClear();
  await renderDock({
    reader: oldReader,
    page: 1,
    layoutRevision: "rev-1",
    progress: saved,
  });
  await click("朗读");
  await click("继续第 2 页原文");
  expect(callsToSpeech()[0][0].text).toBe("旧二段次句。");

  // Re-parsed PDF merges earlier paragraphs and reuses p2-b2 for a different paragraph.
  await click("退出朗读模式");
  vi.mocked(api.synthesizeSpeech).mockClear();
  const reparsedReader = {
    getSpeechPage: async (page: number) =>
      page === 2
        ? [
            { blockId: "p2-b1", text: "新首段。" },
            { blockId: "p2-b2", text: "新二段首句。新二段次句。" },
          ]
        : [{ blockId: "p1-b1", text: "第一页。" }],
    getPageCount: () => 2,
    getLocation: () => ({ type: "pdf", page: 1 }),
    goTo: vi.fn(async () => {}),
  } as unknown as ReaderAdapter;
  await renderDock({
    reader: reparsedReader,
    page: 1,
    layoutRevision: "rev-2",
    progress: saved,
  });
  await click("朗读");
  await click("继续第 2 页原文");
  expect(callsToSpeech()[0][0].text).toBe("新首段。");

  // On the same page with mismatched layoutRevision, don't show a duplicate resume button.
  await click("退出朗读模式");
  await renderDock({
    reader: reparsedReader,
    page: 2,
    layoutRevision: "rev-2",
    progress: saved,
  });
  await click("朗读");
  expect(host.querySelector('[aria-label="继续第 2 页原文"]')).toBeNull();
});

it("holds another resident tab across a slow save so cached v1 audio and stale v1 synthesis never run", async () => {
  const clips = mockClips();
  let serverRevision = config.revision;
  vi.mocked(api.synthesizeSpeech).mockImplementation(async (input) => {
    if (input.revision !== serverRevision) throw conflict();
    return new Blob(["sample"]);
  });
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  document.body.append(hostA, hostB);
  const handleA = createRef<ReadAloudHandle>();
  const handleB = createRef<ReadAloudHandle>();
  const renderTabs = (active: "a" | "b") =>
    act(async () =>
      root.render(
        <>
          <ReadAloud
            ref={handleA}
            active={active === "a"}
            toggleHost={hostA}
            host={hostA}
            pdf={false}
            page={1}
            highlight={false}
          />
          <ReadAloud
            ref={handleB}
            active={active === "b"}
            toggleHost={hostB}
            host={hostB}
            pdf={false}
            page={1}
            highlight={false}
          />
        </>,
      ),
    );
  try {
    await renderTabs("a");
    await act(async () => handleA.current!.read("甲。乙。丙。"));
    expect(callsToSpeech().map(([input]) => input)).toEqual([
      { text: "甲。", revision: "saved" },
      { text: "乙。", revision: "saved" },
    ]);

    // Switch to tab B and start a slow voice change (server already committed v2 before PUT responds).
    await renderTabs("b");
    expect(clips[0].paused).toBe(true);
    await act(async () =>
      hostB.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await act(async () =>
      hostB
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    await editInput(voiceField, "voice-v2");
    const save = delayConfig("saveSpeechConfig");
    await click("保存");
    serverRevision = "v2";

    // Switch back to tab A while B's PUT is still in flight; resume 甲 and finish 甲.
    await renderTabs("a");
    await act(async () =>
      hostA.querySelector<HTMLButtonElement>('[aria-label="继续"]')!.click(),
    );
    await act(async () => clips[0].onended!());
    // Must wait instead of playing cached 乙/v1 or requesting 丙/v1.
    expect(clips).toHaveLength(1);
    expect(callsToSpeech()).toHaveLength(2);
    expect(hostA.querySelector('[aria-label="正在合成…"]')).not.toBeNull();

    // Once B's PUT finishes with v2, tab A clears cache and plays 乙/v2 + prefetches 丙/v2.
    await act(async () =>
      save.resolve({ ...config, voice: "voice-v2", revision: "v2" }),
    );
    expect(clips).toHaveLength(2);
    expect(callsToSpeech().slice(2).map(([input]) => input)).toEqual([
      { text: "乙。", revision: "v2" },
      { text: "丙。", revision: "v2" },
    ]);
  } finally {
    hostA.remove();
    hostB.remove();
  }
});

it("drops a stale initial GET after another tab saves, and recovers cleanly from synthesis 409", async () => {
  const clips = mockClips();
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  document.body.append(hostA, hostB);
  const handleA = createRef<ReadAloudHandle>();
  const handleB = createRef<ReadAloudHandle>();
  const renderTabs = (active: "a" | "b") =>
    act(async () =>
      root.render(
        <>
          <ReadAloud
            ref={handleA}
            active={active === "a"}
            toggleHost={hostA}
            host={hostA}
            pdf={false}
            page={1}
            highlight={false}
            selection="甲。"
          />
          <ReadAloud
            ref={handleB}
            active={active === "b"}
            toggleHost={hostB}
            host={hostB}
            pdf={false}
            page={1}
            highlight={false}
          />
        </>,
      ),
    );
  try {
    await renderTabs("a");
    const staleGet = delayConfig("speechConfig");
    await act(async () =>
      hostA.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await renderTabs("b");
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      revision: "v2",
    });
    await act(async () =>
      hostB.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await act(async () =>
      hostB
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    await editInput(voiceField, "voice-v3");
    vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce({
      ...config,
      voice: "voice-v3",
      revision: "v3",
    });
    await click("保存");

    // Resolve tab A's old v1 GET after B already saved v3.
    await act(async () => staleGet.resolve({ ...config, revision: "v1" }));
    await renderTabs("a");
    await act(async () =>
      hostA
        .querySelector<HTMLButtonElement>('[aria-label="朗读选中内容"]')!
        .click(),
    );
    expect(callsToSpeech()[0][0]).toEqual({ text: "甲。", revision: "v3" });

    // External 409 during synthesis stops playback, refreshes config to v4, and waits for manual restart.
    vi.mocked(api.synthesizeSpeech).mockRejectedValueOnce(conflict());
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      voice: "voice-v4",
      revision: "v4",
    });
    await act(async () => handleA.current!.read("乙。"));
    expect(hostA.querySelector('[role="alert"]')?.textContent).toContain(
      "重新开始",
    );
    expect(hostA.querySelector('[aria-label="停止朗读"]')).toBeNull();
    expect(clips).toHaveLength(1);
    await act(async () =>
      hostA
        .querySelector<HTMLButtonElement>('[aria-label="朗读选中内容"]')!
        .click(),
    );
    expect(callsToSpeech().at(-1)?.[0]).toEqual({
      text: "甲。",
      revision: "v4",
    });
  } finally {
    hostA.remove();
    hostB.remove();
  }
});

it("syncs same-revision remark updates across tabs without stopping audio or clobbering unedited remarks", async () => {
  const clips = mockClips();
  const initial = {
    ...config,
    voice: "ref",
    recent: [{ id: "ref", name: "旧备注" }],
  };
  vi.mocked(api.speechConfig).mockResolvedValue(initial);
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  document.body.append(hostA, hostB);
  const handleA = createRef<ReadAloudHandle>();
  const handleB = createRef<ReadAloudHandle>();
  const renderTabs = (active: "a" | "b") =>
    act(async () =>
      root.render(
        <>
          <ReadAloud
            ref={handleA}
            active={active === "a"}
            toggleHost={hostA}
            host={hostA}
            pdf={false}
            page={1}
            highlight={false}
          />
          <ReadAloud
            ref={handleB}
            active={active === "b"}
            toggleHost={hostB}
            host={hostB}
            pdf={false}
            page={1}
            highlight={false}
          />
        </>,
      ),
    );
  try {
    await renderTabs("a");
    await act(async () => handleA.current!.read("甲。乙。"));
    await renderTabs("b");
    await act(async () =>
      hostB.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await act(async () =>
      hostB
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    await editInput(nickname, "");
    const cleared = { ...initial, recent: [{ id: "ref" }] };
    vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce(cleared);
    await click("保存");
    expect(api.saveSpeechConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ voice: "ref", voiceName: "" }),
    );

    // Switch back to tab A: audio stays alive, remark synced to empty, and saving without editing omits voiceName.
    await renderTabs("a");
    expect(hostA.querySelector('[aria-label="继续"]')).not.toBeNull();
    expect(clips).toHaveLength(1);
    await act(async () =>
      hostA
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    expect(inputValue(nickname)).toBe("");
    vi.mocked(api.saveSpeechConfig).mockResolvedValueOnce(cleared);
    await click("保存");
    expect(vi.mocked(api.saveSpeechConfig).mock.calls[1][0]).not.toHaveProperty(
      "voiceName",
    );
  } finally {
    hostA.remove();
    hostB.remove();
  }
});

it("keeps a newer PUT held when an older 409 verification GET from another tab resolves late", async () => {
  const clips = mockClips();
  let serverRevision = "v2";
  vi.mocked(api.synthesizeSpeech).mockImplementation(async (input) => {
    if (input.revision !== serverRevision) throw conflict();
    return new Blob(["sample"]);
  });
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  document.body.append(hostA, hostB);
  const handleA = createRef<ReadAloudHandle>();
  const handleB = createRef<ReadAloudHandle>();
  const renderTabs = (active: "a" | "b") =>
    act(async () =>
      root.render(
        <>
          <ReadAloud
            ref={handleA}
            active={active === "a"}
            toggleHost={hostA}
            host={hostA}
            pdf={false}
            page={1}
            highlight={false}
          />
          <ReadAloud
            ref={handleB}
            active={active === "b"}
            toggleHost={hostB}
            host={hostB}
            pdf={false}
            page={1}
            highlight={false}
          />
        </>,
      ),
    );
  try {
    // Tab B starts with stale v1, hits 409 against external v2, and its verification GET hangs.
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      revision: "v1",
    });
    await renderTabs("b");
    await act(async () =>
      hostB.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    const oldVerifyGet = delayConfig("speechConfig");
    await act(async () => handleB.current!.read("旧句。"));

    // Switch to tab A, load v2 directly, play 甲 (prefetch 乙), then start saving v3 (PUT hangs).
    await renderTabs("a");
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      revision: "v2",
    });
    await act(async () => handleA.current!.read("甲。乙。丙。"));
    expect(callsToSpeech().slice(1).map(([input]) => input)).toEqual([
      { text: "甲。", revision: "v2" },
      { text: "乙。", revision: "v2" },
    ]);
    await act(async () =>
      hostA
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    await editInput(voiceField, "voice-v3");
    const slowPut = delayConfig("saveSpeechConfig");
    await click("保存");
    serverRevision = "v3";
    await act(async () => clips[0].onended!());
    expect(clips).toHaveLength(1);

    // Release B's older v2 verification GET while A's v3 PUT is still in flight.
    await act(async () => oldVerifyGet.resolve({ ...config, revision: "v2" }));
    // Tab A must stay held in loading, never releasing 乙/v2 or requesting 丙/v2.
    expect(clips).toHaveLength(1);
    expect(callsToSpeech()).toHaveLength(3);

    // Once A's v3 PUT settles, A plays 乙/v3 and prefetches 丙/v3.
    await act(async () =>
      slowPut.resolve({ ...config, voice: "voice-v3", revision: "v3" }),
    );
    expect(clips).toHaveLength(2);
    expect(callsToSpeech().slice(3).map(([input]) => input)).toEqual([
      { text: "乙。", revision: "v3" },
      { text: "丙。", revision: "v3" },
    ]);
  } finally {
    hostA.remove();
    hostB.remove();
  }
});

it("invalidates an idle open tab when another tab's save outcome is unknown", async () => {
  mockClips();
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  document.body.append(hostA, hostB);
  const handleA = createRef<ReadAloudHandle>();
  const handleB = createRef<ReadAloudHandle>();
  const renderTabs = (active: "a" | "b") =>
    act(async () =>
      root.render(
        <>
          <ReadAloud
            ref={handleA}
            active={active === "a"}
            toggleHost={hostA}
            host={hostA}
            pdf={false}
            page={1}
            highlight={false}
            selection="甲。"
          />
          <ReadAloud
            ref={handleB}
            active={active === "b"}
            toggleHost={hostB}
            host={hostB}
            pdf={false}
            page={1}
            highlight={false}
          />
        </>,
      ),
    );
  try {
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      revision: "v1",
    });
    await renderTabs("a");
    await act(async () =>
      hostA.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    expect(hostA.querySelector('[aria-label="朗读选中内容"]')).not.toBeNull();

    // Tab B saves, both PUT and verification GET fail -> unknown outcome.
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      revision: "v1",
    });
    await renderTabs("b");
    await act(async () =>
      hostB.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await act(async () =>
      hostB
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    await editInput(voiceField, "voice-v3");
    vi.mocked(api.saveSpeechConfig).mockRejectedValueOnce(new TypeError("net"));
    vi.mocked(api.speechConfig).mockRejectedValueOnce(new TypeError("net"));
    await click("保存");

    // Idle open tab A must drop stale v1 config and require read-only retry before playing.
    await renderTabs("a");
    expect(hostA.querySelector('[aria-label="朗读选中内容"]')).toBeNull();
    expect(hostA.querySelector('[role="alert"]')?.textContent).toContain(
      "无法确认",
    );
    // Even clicking a paragraph headphone directly must only read back config and ask for confirmation first.
    vi.mocked(api.speechConfig).mockResolvedValueOnce({
      ...config,
      provider: "openai",
      baseUrl: "https://other.example.org/v1",
      model: "tts-1",
      voice: "alloy",
      revision: "v3",
    });
    await act(async () =>
      handleA.current!.read({ side: "source", page: 1, blockId: "p1" }),
    );
    expect(callsToSpeech()).toHaveLength(0);
    expect(hostA.textContent).toContain("OpenAI 兼容");
    expect(hostA.querySelector('[role="alert"]')?.textContent).toContain(
      "重新开始",
    );
    // Second explicit playback action starts synthesis with the confirmed v3 config.
    await act(async () =>
      hostA
        .querySelector<HTMLButtonElement>('[aria-label="朗读选中内容"]')!
        .click(),
    );
    expect(callsToSpeech()).toHaveLength(1);
    expect(callsToSpeech()[0][0]).toEqual({ text: "甲。", revision: "v3" });
  } finally {
    hostA.remove();
    hostB.remove();
  }
});

it("keeps unknown save confirmation requirement even after closing all documents and reopening one in the same window", async () => {
  mockClips();
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    revision: "v1",
  });
  await openSettings();
  await editInput(`input[placeholder="${config.baseUrl}"]`, "https://other.example.org");
  await editInput('input[type="password"]', "new-key");
  vi.mocked(api.saveSpeechConfig).mockRejectedValueOnce(new TypeError("net"));
  vi.mocked(api.speechConfig).mockRejectedValueOnce(new TypeError("net"));
  await click("保存");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "无法确认",
  );

  // Close all documents in the window (unmount the last ReadAloud instance).
  await act(async () => root.render(null));

  // Reopen a document in the same window and trigger selection read-aloud directly.
  const reopened = createRef<ReadAloudHandle>();
  await act(async () =>
    root.render(
      <ReadAloud
        ref={reopened}
        host={host}
        pdf={false}
        page={1}
        highlight={false}
      />,
    ),
  );
  vi.mocked(api.speechConfig).mockResolvedValueOnce({
    ...config,
    baseUrl: "https://other.example.org",
    revision: "v3",
  });
  await act(async () => reopened.current!.read("选区文本。"));
  // First action must only read back config and show confirmation, never synthesize immediately.
  expect(callsToSpeech()).toHaveLength(0);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "重新开始",
  );
  // Second explicit action synthesizes with v3.
  await click("朗读选中内容");
  expect(callsToSpeech()).toHaveLength(1);
  expect(callsToSpeech()[0][0]).toEqual({ text: "选区文本。", revision: "v3" });
});

it("cancels an in-flight resume (during translation recheck or delayed audio.play) when the tab becomes inactive", async () => {
  // 1) In-flight translation verification during resume -> leaving tab cancels resume.
  let gate: ReturnType<typeof deferred<void>> | undefined;
  const reader = {
    getPageCount: () => 1,
    getSpeechPage: vi.fn(async () => {
      if (gate) await gate.promise;
      return [{ blockId: "a", text: "甲。" }];
    }),
    getLocation: () => ({ type: "pdf" as const, page: 1 }),
    goTo: async () => {},
  } as unknown as ReaderAdapter;
  const clips1 = mockClips();
  await renderDock({ active: true, reader, view: "translation" });
  await click("朗读");
  await click("从第 1 页连续朗读译文");
  await click("暂停");
  expect(clips1[0].paused).toBe(true);
  const playsBefore1 = clips1[0].play.mock.calls.length;
  gate = deferred<void>();
  await click("继续");
  await renderDock({ active: false, reader, view: "translation" });
  await act(async () => gate!.resolve());
  expect(clips1[0].paused).toBe(true);
  expect(clips1[0].play).toHaveBeenCalledTimes(playsBefore1);
  await click("退出朗读模式");

  // 2) Delayed audio.play() during resume -> leaving tab pauses and never flips back to playing.
  const delayedPlay = deferred<void>();
  let callIndex = 0;
  const clips2: {
    src: string;
    paused: boolean;
    ended: boolean;
    playbackRate: number;
    onended: (() => void) | null;
    onerror: (() => void) | null;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.stubGlobal(
    "Audio",
    class {
      src = "";
      paused = true;
      ended = false;
      playbackRate = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(() => {
        callIndex++;
        if (callIndex === 1) {
          this.paused = false;
          return Promise.resolve();
        }
        return delayedPlay.promise.then(() => {
          this.paused = false;
        });
      });
      pause = vi.fn(() => {
        this.paused = true;
      });
      constructor() {
        clips2.push(this);
      }
    },
  );
  await renderDock({ active: true, reader: undefined, pdf: false, selection: "测试。" });
  await click("朗读");
  await click("朗读选中内容");
  await click("暂停");
  expect(clips2[0].paused).toBe(true);
  await click("继续");
  await renderDock({ active: false, reader: undefined, pdf: false, selection: "测试。" });
  await act(async () => delayedPlay.resolve());
  expect(clips2[0].paused).toBe(true);
  expect(host.querySelector('[aria-label="继续"]')).not.toBeNull();
});

it("confirms and syncs a remark-only save when the PUT response is lost but verification GET shows the updated remark", async () => {
  const clips = mockClips();
  const initial = {
    ...config,
    voice: "ref",
    recent: [{ id: "ref", name: "old" }],
  };
  const updated = {
    ...config,
    voice: "ref",
    recent: [{ id: "ref", name: "new" }],
  };
  vi.mocked(api.speechConfig).mockResolvedValueOnce(initial);
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  document.body.append(hostA, hostB);
  const handleA = createRef<ReadAloudHandle>();
  const handleB = createRef<ReadAloudHandle>();
  const renderTabs = (active: "a" | "b") =>
    act(async () =>
      root.render(
        <>
          <ReadAloud
            ref={handleA}
            active={active === "a"}
            toggleHost={hostA}
            host={hostA}
            pdf={false}
            page={1}
            highlight={false}
          />
          <ReadAloud
            ref={handleB}
            active={active === "b"}
            toggleHost={hostB}
            host={hostB}
            pdf={false}
            page={1}
            highlight={false}
          />
        </>,
      ),
    );
  try {
    await renderTabs("a");
    await act(async () => handleA.current!.read("甲。乙。"));
    vi.mocked(api.speechConfig).mockResolvedValueOnce(initial);
    await renderTabs("b");
    await act(async () =>
      hostB.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
    );
    await act(async () =>
      hostB
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    await editInput(nickname, "new");
    vi.mocked(api.saveSpeechConfig).mockRejectedValueOnce(
      new TypeError("dropped response"),
    );
    vi.mocked(api.speechConfig).mockResolvedValueOnce(updated);
    await click("保存");

    expect(api.saveSpeechConfig).toHaveBeenCalledOnce();
    expect(hostB.querySelector('[role="alert"]')).toBeNull();
    await act(async () =>
      hostB
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    expect(inputValue(nickname)).toBe("new");

    await renderTabs("a");
    expect(hostA.querySelector('[aria-label="继续"]')).not.toBeNull();
    expect(clips).toHaveLength(1);
    await act(async () =>
      hostA
        .querySelector<HTMLButtonElement>('[aria-label="朗读设置"]')!
        .click(),
    );
    expect(inputValue(nickname)).toBe("new");
  } finally {
    hostA.remove();
    hostB.remove();
  }
});
