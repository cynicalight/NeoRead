// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type { Message, WorkbenchArtifact } from "@neoread/core";
import { AnswerImages, ChatMedia, ImagePlacements } from "./ChatMedia";
import { MessageMarkdown } from "./MessageMarkdown";

const message: Message = {
  id: "reply",
  sessionId: "this",
  role: "assistant",
  documentId: "",
  content: "",
  createdAt: "",
};
const chart: WorkbenchArtifact = {
  id: "plot",
  kind: "file",
  sessionId: "this",
  messageId: "reply",
  title: "产出",
  source: "agent",
  filename: "chart.png",
  mediaType: "image/png",
  createdAt: "",
};
const text = "说明\n\n![发电量](chart.png)\n\n解读";
let host: HTMLDivElement, root: Root;
const request = vi.fn(async () => new Blob([], { type: "image/png" }));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe() {
        queueMicrotask(() => {
          if (this.active)
            this.callback(
              [{ isIntersecting: true } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            );
        });
      }
      active = true;
      disconnect() {
        this.active = false;
      }
    },
  );
  vi.spyOn(api, "chatMedia").mockImplementation(request);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:test";
      }
      static revokeObjectURL() {}
    },
  );
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  request.mockClear();
});
async function render(
  content: string,
  artifacts: WorkbenchArtifact[],
  generating = false,
  tail = false,
) {
  await act(async () =>
    root.render(
      <ImagePlacements>
        <AnswerImages message={message} artifacts={artifacts}>
          <MessageMarkdown
            content={content}
            generating={generating}
            animated={false}
          />
        </AnswerImages>
        {tail && <ChatMedia message={message} artifacts={artifacts} />}
      </ImagePlacements>,
    ),
  );
}
it("places a saved image between paragraphs once, including when the artifact arrives late", async () => {
  await render(text, [chart], true);
  await render(text, []);
  expect(request).not.toHaveBeenCalled();
  await render(text, [chart], false, true);
  expect(request).toHaveBeenCalledWith(
    "this",
    "reply",
    "artifact-plot",
    expect.any(AbortSignal),
  );
  expect(host.querySelectorAll("img")).toHaveLength(1);
  expect(host.querySelector("p:nth-child(2) img")?.getAttribute("alt")).toBe(
    "发电量",
  );
  await render("`![发电量](chart.png)`", [chart], false, true);
  expect(host.querySelector(".message-markdown img")).toBeNull();
  expect(host.querySelector("img")?.alt).toBe("产出");
});
it("never resolves unrelated, ambiguous, remote, encoded traversal or non-raster references", async () => {
  for (const items of [
    [{ ...chart, sessionId: "other" }],
    [{ ...chart, messageId: "previous" }],
    [chart, { ...chart, id: "duplicate" }],
    [{ ...chart, mediaType: "image/svg+xml" }],
  ]) {
    await render(text, items);
  }
  await render(
    [
      "../chart.png",
      "%2e%2e%2fchart.png",
      "file:///chart.png",
      "https://example.org/chart.png",
      "//example.org/chart.png",
      "/chart.png",
      "plots/chart.png",
      "chart.png?x",
      "%xz",
    ]
      .map((src) => `![拒绝](${src})`)
      .join("\n\n"),
    [chart],
  );
  expect(host.querySelector("img")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
