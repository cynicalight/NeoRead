// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { Annotation } from "@neoread/core";
import { expect, it, vi } from "vitest";
import { AnnotationToolbar } from "./AnnotationToolbar";

const annotation = {
  id: "a1",
  kind: "highlight",
  quote: "quoted text",
  note: "",
  color: "#ffd400",
  location: { type: "pdf", page: 1 },
} as unknown as Annotation;

it("offers asking AI directly and quoting, like the selection toolbar", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onAskAI = vi.fn();
  const onQuote = vi.fn();
  await act(async () =>
    root.render(
      <AnnotationToolbar
        annotation={annotation}
        anchor={{ x: 10, top: 10, bottom: 20 }}
        pane={createRef()}
        onDelete={vi.fn()}
        onNote={vi.fn()}
        onAskAI={onAskAI}
        onQuote={onQuote}
      />,
    ),
  );
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  await act(async () => button("问 AI").click());
  expect(onAskAI).toHaveBeenCalledWith(annotation);
  expect(onQuote).not.toHaveBeenCalled();
  await act(async () => button("加入对话").click());
  expect(onQuote).toHaveBeenCalledWith(annotation);
  expect(onAskAI).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  host.remove();
});

it("lets AI answer an unanswered question and still offers quoting it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const question = { ...annotation, kind: "question" } as Annotation;
  const onAskAI = vi.fn();
  const onQuote = vi.fn();
  const onAnswer = vi.fn();
  await act(async () =>
    root.render(
      <AnnotationToolbar
        annotation={question}
        anchor={{ x: 10, top: 10, bottom: 20 }}
        pane={createRef()}
        onDelete={vi.fn()}
        onNote={vi.fn()}
        onAskAI={onAskAI}
        onQuote={onQuote}
        onAnswer={onAnswer}
      />,
    ),
  );
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button("问 AI")).toBeNull();
  await act(async () => button("让 AI 回答")!.click());
  expect(onAnswer).toHaveBeenCalledWith(question);
  await act(async () => button("加入对话")!.click());
  expect(onQuote).toHaveBeenCalledWith(question);
  expect(onAskAI).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  host.remove();
});
