// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, RequestError } from "@neoread/api";
import type * as NeoReadAPI from "@neoread/api";
import type { WorkbenchArtifactDetail } from "@neoread/core";
import { downloadText } from "../download";
import { WorkbenchArtifacts } from "./WorkbenchArtifacts";

vi.mock("@neoread/api", async (importOriginal) => {
  const original = await importOriginal<typeof NeoReadAPI>();
  return {
    ...original,
    api: {
      ...original.api,
      workbenchArtifact: vi.fn(),
      updateWorkbenchArtifact: vi.fn(),
      deleteWorkbenchReport: vi.fn(),
    },
  };
});
vi.mock("../chat/MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <p>{content}</p>,
}));
vi.mock("../download", () => ({ downloadText: vi.fn(), downloadBlob: vi.fn() }));

const report = {
  id: "saved-report",
  title: "研究报告",
  source: "manual",
  kind: "markdown",
  createdAt: "2026-12-07T00:00:00Z",
  sessionId: "source-session",
  messageId: "source-answer",
  chatRunId: "source-run",
  workspaceId: "research",
  workspaceName: "研究工作区",
  sessionTitle: "论文整理",
  available: true,
  content: "初版报告正文",
  revision: "initial-revision",
} satisfies WorkbenchArtifactDetail;

let host: HTMLDivElement;
let root: Root;
const detail = vi.mocked(api.workbenchArtifact);
const update = vi.mocked(api.updateWorkbenchArtifact);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no layout; CodeMirror measures text through ranges.
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const preview = () => host.querySelector('article[aria-label="产出预览"]')!;
const editor = () => document.querySelector('[data-slot="dialog-content"]')!;
const confirm = () => document.querySelector('[role="alertdialog"]')!;
const sourceContent = () =>
  editor().querySelector<HTMLElement>('.cm-content[aria-label="编辑报告正文"]')!;
/** The report editor's text, read and driven as the user would. */
const source = () => {
  const content = sourceContent();
  const view = EditorView.findFromDOM(content)!;
  return {
    value: view.state.doc.toString(),
    view,
    dispatchEvent: (event: Event) => content.dispatchEvent(event),
  };
};

function button(label: string, within: ParentNode) {
  return Array.from(within.querySelectorAll("button")).find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent.trim()) === label,
  );
}
async function click(label: string, within: ParentNode) {
  const control = button(label, within);
  expect(control, label).toBeDefined();
  await act(async () => control!.click());
}
async function openOutput(output: WorkbenchArtifactDetail) {
  detail.mockResolvedValue(output);
  const onOpenThread = vi.fn();
  await act(async () => {
    root.render(
      <WorkbenchArtifacts
        items={[output]}
        retry={() => {}}
        selectedId={output.id}
        onSelect={() => {}}
        onDeleted={() => {}}
        onOpenThread={onOpenThread}
      />,
    );
  });
  await vi.waitFor(() => expect(button("导出", preview())).toBeDefined());
  return onOpenThread;
}
async function editSource() {
  await click("编辑报告", preview());
  await vi.waitFor(() => expect(sourceContent()).not.toBeNull());
  expect(button("源码", editor())).toBeUndefined();
}
async function changeText(body: string) {
  const { view } = source();
  await act(async () => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: body },
      userEvent: "input.type",
    });
  });
}

it("keeps the saved preview during a failed save and exports the saved response after retry", async () => {
  const onOpenThread = await openOutput(report);
  await vi.waitFor(() => expect(preview().textContent).toContain(report.content));
  expect(preview().querySelector('[role="textbox"], textarea, [contenteditable="true"]')).toBeNull();
  await editSource();
  expect(source().value).toBe(report.content);
  expect(button("保存", editor())?.disabled).toBe(true);

  const imagePaste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(imagePaste, "clipboardData", {
    value: { files: [new File(["image"], "test.png", { type: "image/png" })], getData: () => "" },
  });
  await act(async () => { source().dispatchEvent(imagePaste); });
  // Reports have no attachment to upload into: the image is not inserted.
  expect(source().value).toBe(report.content);

  await changeText("修改后的报告正文");
  await act(async () => {
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(source().value).toBe("修改后的报告正文");
  expect(preview().textContent).toContain(report.content);
  await click("取消", editor());
  expect(confirm().textContent).toContain("放弃修改？");
  await click("继续编辑", confirm());
  expect(source().value).toBe("修改后的报告正文");
  expect(update).not.toHaveBeenCalled();

  // This test target uses ES2022, before Promise.withResolvers.
  let finishSave!: (saved: WorkbenchArtifactDetail) => void;
  const saving = new Promise<WorkbenchArtifactDetail>((resolve) => {
    finishSave = resolve;
  });
  update
    .mockRejectedValueOnce(new Error("暂时无法保存"))
    .mockReturnValueOnce(saving);
  await click("保存", editor());
  expect(editor().querySelector('[role="alert"]')?.textContent).toBe("暂时无法保存");
  expect(source().value).toBe("修改后的报告正文");
  expect(preview().textContent).toContain(report.content);
  await click("保存", editor());
  expect(button("正在保存…", editor())?.disabled).toBe(true);
  expect(button("取消", editor())?.disabled).toBe(true);
  expect(preview().textContent).not.toContain("修改后的报告正文");
  expect(update.mock.calls).toEqual([
    [report.id, { content: "修改后的报告正文", revision: report.revision }],
    [report.id, { content: "修改后的报告正文", revision: report.revision }],
  ]);
  const saved = { ...report, content: "服务端保存的报告正文", revision: "saved-revision" };
  await act(async () => finishSave(saved));
  await vi.waitFor(() => expect(editor()).toBeNull());
  expect(preview().textContent).toContain(saved.content);
  expect(preview().textContent).not.toContain(report.content);
  expect(preview().textContent).toContain(report.workspaceName);
  await click("导出", preview());
  expect(downloadText).toHaveBeenCalledExactlyOnceWith(saved.content, "研究报告.md", "text/markdown;charset=utf-8");
  await click("来源对话", preview());
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith({
    sessionId: report.sessionId, messageId: report.messageId, chatRunId: report.chatRunId,
  });
  await editSource();
  await changeText("未保存的修改");
  await click("取消", editor());
  await click("放弃修改", confirm());
  await vi.waitFor(() => expect(editor()).toBeNull());
  expect(preview().textContent).toContain(saved.content);
  expect(preview().textContent).not.toContain("未保存的修改");
});

it("preserves a conflicting automation draft until a confirmed reload succeeds", async () => {
  const automated = { ...report, source: "automation" as const };
  await openOutput(automated);
  await editSource();
  await changeText("此窗口的修改");
  update.mockRejectedValueOnce(new RequestError("报告版本已变更", undefined, undefined, 409));
  await click("保存", editor());
  expect(source().value).toBe("此窗口的修改");
  expect(button("保存", editor())).toBeUndefined();
  await click("重新载入最新版本", editor());
  await click("继续编辑", confirm());
  expect(detail).toHaveBeenCalledTimes(1);
  expect(source().value).toBe("此窗口的修改");

  const latest = { ...automated, content: "另一窗口已保存的版本", revision: "remote-revision" };
  detail.mockRejectedValueOnce(new Error("暂时无法载入")).mockResolvedValue(latest);
  await click("重新载入最新版本", editor());
  await click("重新载入", confirm());
  expect(editor().textContent).toContain("暂时无法载入");
  expect(source().value).toBe("此窗口的修改");
  await click("重新载入最新版本", editor());
  await click("重新载入", confirm());
  expect(source().value).toBe(latest.content);
  expect(preview().textContent).toContain(latest.content);
  await changeText("基于最新版本编辑");
  update.mockResolvedValueOnce({
    ...latest,
    content: "基于最新版本编辑",
    revision: "merged-revision",
  });
  await click("保存", editor());
  expect(update).toHaveBeenLastCalledWith(automated.id, {
    content: "基于最新版本编辑",
    revision: latest.revision,
  });
  await vi.waitFor(() => expect(editor()).toBeNull());
  expect(preview().textContent).toContain("基于最新版本编辑");
});

it("shows the two origin names separately from the automation badge and keeps missing sources visible", async () => {
  const automated = { ...report, id: "auto", source: "automation" as const, title: "每日简报", sessionTitle: "每天阅读" };
  const missing = { ...report, id: "old", title: "旧报告", sessionTitle: undefined, workspaceId: undefined, workspaceName: undefined };
  await act(async () => root.render(
    <WorkbenchArtifacts items={[report, automated, missing]} retry={vi.fn()} onSelect={vi.fn()} onDeleted={vi.fn()} onOpenThread={vi.fn()} />,
  ));
  expect(button(report.title, host)?.textContent).toContain("研究工作区 / 论文整理");
  expect(button(report.title, host)?.textContent).not.toContain("自动任务");
  expect(button(automated.title, host)?.textContent).toContain("研究工作区 / 每天阅读自动任务");
  expect(button(automated.title, host)?.querySelector("time")?.dateTime).toBe(report.createdAt);
  expect(button(missing.title, host)?.textContent).toContain("未关联工作区 / 来源对话不可用");
});

it("leaves the preview intact on cancel or failure, and reports only the confirmed deletion", async () => {
  const onDeleted = vi.fn();
  const remove = vi.mocked(api.deleteWorkbenchReport);
  remove.mockRejectedValueOnce(new Error("storage")).mockResolvedValueOnce(undefined);
  detail.mockResolvedValue(report);
  await act(async () => root.render(
    <WorkbenchArtifacts items={[report]} selectedId={report.id} retry={vi.fn()} onSelect={vi.fn()} onDeleted={onDeleted} onOpenThread={vi.fn()} />,
  ));
  await vi.waitFor(() => expect(preview().textContent).toContain(report.content));
  await click("删除报告「研究报告」", host);
  await click("取消", confirm());
  expect(remove).not.toHaveBeenCalled();
  await click("删除报告「研究报告」", host);
  await click("删除报告", confirm());
  expect(confirm().querySelector('[role="alert"]')?.textContent).toContain("无法删除报告");
  expect(preview().textContent).toContain(report.content);
  expect(onDeleted).not.toHaveBeenCalled();
  await click("删除报告", confirm());
  expect(remove.mock.calls).toEqual([[report.id], [report.id]]);
  expect(onDeleted).toHaveBeenCalledExactlyOnceWith(report);
});

it("does not expose the report editor for a workspace file", async () => {
  await openOutput({
    ...report,
    id: "workspace-file",
    kind: "file",
    filename: "archive.zip",
    content: undefined,
    revision: undefined,
  });
  expect(button("保存文件副本", preview())).toBeDefined();
  expect(button("编辑报告", preview())).toBeUndefined();
  expect(button("删除报告「研究报告」", host)).toBeUndefined();
});

it("switches to the default workspace when it loads after the page opens", async () => {
  const elsewhere = { ...report, id: "elsewhere", title: "别处的报告", workspaceId: "other", workspaceName: "其他工作区" };
  const render = (defaultWorkspace?: { id: string; name: string }) =>
    act(async () => root.render(
      <WorkbenchArtifacts items={[report, elsewhere]} retry={vi.fn()} onSelect={vi.fn()} onDeleted={vi.fn()} onOpenThread={vi.fn()} defaultWorkspace={defaultWorkspace} />,
    ));
  await render();
  expect(button(elsewhere.title, host)).toBeDefined();
  await render({ id: report.workspaceId, name: report.workspaceName });
  expect(button(report.title, host)).toBeDefined();
  expect(button(elsewhere.title, host)).toBeUndefined();
});
