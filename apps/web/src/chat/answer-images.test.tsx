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
const preview = (digest: string | null) => ({
  blob: new Blob([digest ?? ""], { type: "image/png" }),
  digest,
});
const request = vi.fn(
  async (_session: string, _message: string, media: string) =>
    preview(media === "0" ? "draft" : "final"),
);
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
  request.mockReset();
});
async function render(
  content: string,
  artifacts: WorkbenchArtifact[],
  generating = false,
  tail = false,
  tools = 0,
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
        {tail && (
          <ChatMedia
            message={{ ...message, imageCount: tools }}
            artifacts={artifacts}
          />
        )}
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
it("hides the identical tool result only after the inline picture loads and restores it on removal", async () => {
  await render(text, [chart], false, true, 2);
  const labels = () =>
    Array.from(host.querySelectorAll("img"), (img) => img.alt);
  const inline = host.querySelector(".message-markdown img");
  expect(labels()).toEqual(["发电量", "图片 1", "图片 2"]);
  act(() => {
    inline?.dispatchEvent(new Event("load"));
  });
  expect(labels()).toEqual(["发电量", "图片 1"]);
  await render("不再引用图片", [], false, true, 2);
  expect(labels()).toEqual(["图片 1", "图片 2"]);
});
it("keeps tool results when the inline file is unavailable, fails decoding or lacks a digest", async () => {
  request.mockImplementation(async (_s, _m, key) => {
    if (key === "artifact-gone") throw new Error("409");
    return preview(key === "artifact-unknown" ? null : "final");
  });
  for (const id of ["gone", "broken", "unknown"]) {
    await render(text, [{ ...chart, id }], false, true, 1);
    const inline = host.querySelector(".message-markdown img");
    if (id === "gone") expect(inline).toBeNull();
    else
      act(() => {
        inline?.dispatchEvent(new Event(id === "broken" ? "error" : "load"));
      });
    expect(host.querySelector('img[alt="图片 1"]')).not.toBeNull();
  }
});
it("does not suppress equal bytes in another reply, session or user upload", async () => {
  request.mockResolvedValue(preview("final"));
  await act(async () =>
    root.render(
      <ImagePlacements>
        <AnswerImages message={message} artifacts={[chart]}>
          <MessageMarkdown content={text} />
        </AnswerImages>
        <ChatMedia
          message={{ ...message, id: "other", imageCount: 1 }}
          artifacts={[]}
        />
        <ChatMedia
          message={{ ...message, sessionId: "other", imageCount: 1 }}
          artifacts={[]}
        />
        <ChatMedia
          message={{ ...message, role: "user", imageCount: 1 }}
          artifacts={[]}
        />
      </ImagePlacements>,
    ),
  );
  act(() => {
    host
      .querySelector(".message-markdown img")
      ?.dispatchEvent(new Event("load"));
  });
  expect(host.querySelectorAll("img")).toHaveLength(4);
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
