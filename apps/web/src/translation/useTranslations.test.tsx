// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TranslationBlock } from "@neoread/core";
import { api } from "@neoread/api";
import { useTranslations } from "./useTranslations";
vi.mock("@neoread/api", () => ({ api: { translationStream: vi.fn() } }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
it("does not drive annotation refresh from chapter snapshots or translation events", async () => {
  let receive!: Parameters<typeof api.translationStream>[2];
  vi.mocked(api.translationStream).mockImplementation(
    async (_id, signal, callback) => {
      receive = callback;
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  );
  const changed = vi.fn();
  window.addEventListener("neoread:annotations-changed", changed);
  function Fixture() {
    useTranslations("doc");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Fixture />));
    const data = {
      blockId: "p1-b1",
      sourceHash: "hash",
      status: "complete" as const,
      sentences: [],
    };
    await act(async () => receive({ event: "snapshot", data: [data] }));
    expect(changed).not.toHaveBeenCalled();
    await act(async () => receive({ event: "translation", data }));
    expect(changed).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener("neoread:annotations-changed", changed);
  }
});

it("replaces the subscription and drops old translations when the layout revision changes", async () => {
  const receivers: Parameters<typeof api.translationStream>[2][] = [];
  const signals: AbortSignal[] = [];
  vi.mocked(api.translationStream).mockReset();
  vi.mocked(api.translationStream).mockImplementation(
    async (_id, signal, callback) => {
      receivers.push(callback);
      signals.push(signal);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  );
  let seen: string[] = [];
  function Fixture({ revision }: { revision: string }) {
    seen = useTranslations("doc", undefined, true, revision).translations.map(
      (t) => `${t.blockId}:${t.status}`,
    );
    return null;
  }
  const block = (status: "complete" | "pending") => ({
    blockId: "p1-b1",
    sourceHash: status,
    status,
    sentences: [],
  });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Fixture revision="old" />));
    await act(async () =>
      receivers[0]({ event: "snapshot", data: [block("complete")] }),
    );
    expect(seen).toEqual(["p1-b1:complete"]);
    await act(async () => root.render(<Fixture revision="new" />));
    expect(seen).toEqual([]);
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    await act(async () =>
      receivers[0]({ event: "translation", data: block("complete") }),
    );
    expect(seen).toEqual([]);
    await act(async () =>
      receivers[1]({ event: "snapshot", data: [block("pending")] }),
    );
    expect(seen).toEqual(["p1-b1:pending"]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("reuses unchanged TranslationBlock references across tab-switch snapshots and replaces changed rows", async () => {
  const receivers: Parameters<typeof api.translationStream>[2][] = [];
  vi.mocked(api.translationStream).mockImplementation(
    async (_id, signal, callback) => {
      receivers.push(callback);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  );
  let latest: TranslationBlock[] = [];
  function Fixture({ active }: { active: boolean }) {
    latest = useTranslations("doc-reuse", undefined, active).translations;
    return null;
  }
  const makeRows = (secondTarget: string): TranslationBlock[] => [
    {
      blockId: "p1-b1",
      sourceHash: "h1",
      status: "complete",
      sentences: [{ source: "A.", target: "甲。" }],
    },
    {
      blockId: "p1-b2",
      sourceHash: "h2",
      status: "complete",
      sentences: [{ source: "B.", target: secondTarget }],
    },
  ];
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Fixture active={true} />));
    await act(async () =>
      receivers[0]!({ event: "snapshot", data: makeRows("乙。") }),
    );
    const firstSnapshot = latest;
    const firstRow0 = latest[0];
    const firstRow1 = latest[1];

    // Switch tab away and back, then receive identical snapshot
    await act(async () => root.render(<Fixture active={false} />));
    await act(async () => root.render(<Fixture active={true} />));
    await act(async () =>
      receivers[1]!({ event: "snapshot", data: makeRows("乙。") }),
    );
    expect(latest).toBe(firstSnapshot);
    expect(latest[0]).toBe(firstRow0);
    expect(latest[1]).toBe(firstRow1);

    // Receive snapshot with updated target on row 1 (same sourceHash!)
    await act(async () =>
      receivers[1]!({ event: "snapshot", data: makeRows("新乙。") }),
    );
    expect(latest).not.toBe(firstSnapshot);
    expect(latest[0]).toBe(firstRow0);
    expect(latest[1]).not.toBe(firstRow1);
    expect(latest[1]?.sentences[0]?.target).toBe("新乙。");

    // Receive snapshot where only paragraphStart changed (same sourceHash and text)
    const beforePara = latest;
    const beforeRow0 = latest[0];
    const beforeRow1 = latest[1];
    const withParaStart = makeRows("新乙。");
    withParaStart[1]!.sentences[0]!.paragraphStart = true;
    await act(async () =>
      receivers[1]!({ event: "snapshot", data: withParaStart }),
    );
    expect(latest).not.toBe(beforePara);
    expect(latest[0]).toBe(beforeRow0);
    expect(latest[1]).not.toBe(beforeRow1);
    expect(latest[1]?.sentences[0]?.paragraphStart).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});
