// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { WorkbenchComposer, type WorkbenchDraft } from "./WorkbenchComposer";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("fills the shown suggestion on Tab and keeps the documents picked with @", async () => {
  const onChange = vi.fn<(draft: WorkbenchDraft) => void>();
  await act(async () =>
    root.render(
      <TooltipProvider>
        <WorkbenchComposer
          documents={[]}
          libraries={["papers"]}
          draft={{ prompt: "", documentIds: ["picked"] }}
          onChange={onChange}
          canSend={false}
          busy={false}
          onSend={() => {}}
          onSettings={() => {}}
          placeholder="输入"
          suggestions={[{ title: "总结最近导入的论文" }]}
          modelOutside
        />
      </TooltipProvider>,
    ),
  );
  const prompt = host.querySelector("textarea")!;
  await act(async () =>
    prompt.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    ),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    prompt: "总结最近导入的论文",
    documentIds: ["picked"],
  });
});
