// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type SkillSummary } from "@neoread/api";
import { ChatCommandInput } from "./ChatCommandInput";
import { SkillPicker } from "./SkillPicker";

vi.mock("@neoread/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@neoread/api")>()),
  api: {
    skills: vi.fn(),
    draftSkill: vi.fn(),
    saveSkill: vi.fn(),
  },
}));
vi.mock("./custom-prompts", () => ({
  useCustomPrompts: () => ({ prompts: [], loading: false }),
}));

const sampleSkills: SkillSummary[] = [
  { name: "paper-polish", description: "润色学术论文表达并保持原意", source: "agents" },
  { name: "review-derivation", description: "逐步检查数学公式和推导", source: "claude" },
  { name: "brief-notes", description: "", source: "codex" },
];

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.mocked(api.skills).mockResolvedValue(sampleSkills);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const setInput = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

function Harness({
  initial,
  sessionId,
  workspaceId,
}: {
  initial?: string;
  sessionId?: string;
  workspaceId?: string;
}) {
  const effectiveSessionId = sessionId === undefined ? undefined : sessionId;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [skill, setSkill] = useState<string | undefined>(initial);
  const [value, setValue] = useState("");
  return (
    <div>
      <ChatCommandInput
        documentId="doc"
        documents={[]}
        sessionId={effectiveSessionId}
        workspaceId={workspaceId}
        inputRef={inputRef}
        value={value}
        onChange={setValue}
        skill={skill}
        showSkillChip={false}
        onSkillChange={setSkill}
        onNew={() => {}}
        onExit={() => {}}
        onSend={() => {
          setValue("");
          setSkill(undefined);
        }}
      />
      <SkillPicker
        value={skill}
        sessionId={effectiveSessionId}
        workspaceId={workspaceId}
        returnFocus={inputRef}
        onChange={(next) => {
          setSkill(next);
          inputRef.current?.focus();
        }}
      />
    </div>
  );
}

it("loads skills on open, shows each name and description, and selects or clears via the pill", async () => {
  await act(async () => root.render(<Harness />));
  expect(api.skills).not.toHaveBeenCalled();

  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择技能"]')!;
  expect(trigger.textContent).toContain("技能");
  await act(async () => trigger.click());

  expect(api.skills).toHaveBeenCalledOnce();
  const group = document.querySelector('[role="group"][aria-label="可用技能"]')!;
  const items = Array.from(group.querySelectorAll<HTMLButtonElement>("button"));
  expect(items).toHaveLength(3);
  expect(items[0]!.textContent).toContain("paper-polish");
  expect(items[0]!.textContent).toContain("润色学术论文表达并保持原意");
  expect(items[1]!.textContent).toContain("review-derivation");
  expect(items[1]!.textContent).toContain("逐步检查数学公式和推导");
  expect(items[2]!.textContent).toContain("brief-notes");
  expect(items[2]!.textContent).toContain("暂无简介");

  await act(async () => items[0]!.click());
  const selectedTrigger = host.querySelector<HTMLButtonElement>(
    'button[aria-label="切换技能，当前为 paper-polish"]',
  )!;
  expect(selectedTrigger.textContent).toContain("paper-polish");
  expect(document.activeElement).toBe(host.querySelector("textarea"));

  // Reopen and toggle the same skill off.
  await act(async () => selectedTrigger.click());
  const activeOption = document.querySelector<HTMLButtonElement>(
    '[role="group"][aria-label="可用技能"] button[aria-pressed="true"]',
  )!;
  expect(activeOption.textContent).toContain("paper-polish");
  await act(async () => activeOption.click());
  expect(host.querySelector('button[aria-label="选择技能"]')).not.toBeNull();
});

it("filters skills by name and description and selects the top match on Enter", async () => {
  await act(async () => root.render(<Harness />));
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="选择技能"]')!.click(),
  );
  const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索技能"]')!;
  await setInput(search, "公式");

  const items = document.querySelectorAll('[role="group"][aria-label="可用技能"] button');
  expect(items).toHaveLength(1);
  expect(items[0]!.textContent).toContain("review-derivation");

  // IME Enter must not select.
  await act(async () => {
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
    );
  });
  expect(host.querySelector('button[aria-label="切换技能，当前为 review-derivation"]')).toBeNull();

  // Normal Enter selects the visible match.
  await act(async () => {
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(
    host.querySelector('button[aria-label="切换技能，当前为 review-derivation"]'),
  ).not.toBeNull();

  // Quick-clear button on the pill removes the skill without reopening the popover.
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="移除技能 review-derivation"]')!.click(),
  );
  expect(host.querySelector('button[aria-label="选择技能"]')).not.toBeNull();
});

it("stays synced with slash-command skill selection without duplicating chips", async () => {
  await act(async () => root.render(<Harness />));
  const textarea = host.querySelector("textarea")!;
  await act(async () => textarea.focus());
  await setInput(textarea, "/paper");
  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });

  // Pill displays the skill picked via /, and ChatCommandInput hides its duplicate chip.
  expect(host.querySelector(".quote-chips")).toBeNull();
  expect(
    host.querySelector('button[aria-label="切换技能，当前为 paper-polish"]'),
  ).not.toBeNull();
});

it("shows empty and error states cleanly and allows creating a skill", async () => {
  vi.mocked(api.skills).mockRejectedValueOnce(new Error("boom"));
  await act(async () => root.render(<Harness />));
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择技能"]')!;
  await act(async () => trigger.click());
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法读取技能列表");

  // Close and reopen when no skills exist.
  await act(async () => trigger.click());
  vi.mocked(api.skills).mockResolvedValueOnce([]);
  await act(async () => trigger.click());
  expect(document.querySelector('[role="status"]')?.textContent).toContain("还没有可用技能");

  // Clicking "创建技能" opens the manual skill dialog.
  const createBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "创建技能",
  )!;
  await act(async () => createBtn.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("创建技能");
});

it("focuses the search input immediately on first open while skills are still loading", async () => {
  let resolveSkills!: (items: SkillSummary[]) => void;
  vi.mocked(api.skills).mockImplementationOnce(
    () =>
      new Promise<SkillSummary[]>((resolve) => {
        resolveSkills = resolve;
      }),
  );

  await act(async () => root.render(<Harness />));
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择技能"]')!;
  await act(async () => trigger.click());

  const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索技能"]')!;
  expect(search).not.toBeNull();
  expect(document.activeElement).toBe(search);

  await act(async () => {
    resolveSkills(sampleSkills);
    await Promise.resolve();
  });

  expect(document.activeElement).toBe(search);
  await act(async () => {
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(
    host.querySelector('button[aria-label="切换技能，当前为 paper-polish"]'),
  ).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("passes sessionId and workspaceId to api.skills and resets cached skills across scopes", async () => {
  vi.mocked(api.skills)
    .mockResolvedValueOnce([
      { name: "ws-alpha", description: "工作区 A 技能", source: "pi" },
    ])
    .mockResolvedValueOnce([
      { name: "ws-beta", description: "工作区 B 技能", source: "pi" },
    ]);

  await act(async () =>
    root.render(<Harness sessionId="sess-1" workspaceId="ws-1" />),
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择技能"]')!;
  await act(async () => trigger.click());
  expect(api.skills).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    "sess-1",
    "ws-1",
  );
  expect(document.body.textContent).toContain("ws-alpha");

  await act(async () =>
    root.render(<Harness sessionId={undefined} workspaceId="ws-2" />),
  );
  expect(api.skills).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    undefined,
    "ws-2",
  );
  expect(document.body.textContent).toContain("ws-beta");
  expect(document.body.textContent).not.toContain("ws-alpha");
});
