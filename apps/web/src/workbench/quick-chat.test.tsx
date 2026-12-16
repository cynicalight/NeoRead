// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkbenchComposerStore } from "./composer-store";
import { useQuickChat } from "./quick-chat";
import { WorkbenchQuickChat } from "./WorkbenchQuickChat";

const mounts: (string | undefined)[] = [];
vi.mock("./LiveWorkbench", () => ({
  LiveWorkbench: ({
    initialSessionId,
    onSessionChange,
  }: {
    initialSessionId?: string;
    onSessionChange?: (session?: { id: string; title: string }) => void;
  }) => {
    if (!mounts.includes(initialSessionId)) mounts.push(initialSessionId);
    return (
      <button
        type="button"
        onClick={() => onSessionChange?.({ id: "sent", title: "已发送" })}
      >
        发送
      </button>
    );
  },
}));

let root: Root;
let host: HTMLDivElement;
const composerStore = createWorkbenchComposerStore();

const render = (visible: boolean) =>
  act(async () =>
    root.render(
      <WorkbenchQuickChat
        visible={visible}
        composerStore={composerStore}
        onSettings={() => {}}
        onAbout={() => {}}
        onQuickFind={() => {}}
      />,
    ),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  mounts.length = 0;
  useQuickChat.setState({
    open: true,
    anchor: { right: 16, bottom: 16 },
    session: undefined,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useQuickChat.setState({ open: false, anchor: undefined, session: undefined });
  vi.unstubAllGlobals();
});

it("comes back on the same conversation after the library is hidden and shown", async () => {
  await render(true);
  expect(mounts).toEqual([undefined]);
  await act(async () =>
    host
      .querySelector("button:not([aria-label])")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await render(false);
  await render(true);
  expect(mounts).toEqual([undefined, "sent"]);
  expect(useQuickChat.getState().session?.id).toBe("sent");
});
