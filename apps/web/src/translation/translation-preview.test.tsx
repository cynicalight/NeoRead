// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import { useTranslations } from "./useTranslations";
vi.mock("@neoread/api", () => ({ api: { translationStream: vi.fn() } }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function PreviewFixture({ id }: { id: string }) {
  const { translations, previews } = useTranslations(id);
  return (
    <>
      {translations.map((b) => (
        <p key={b.blockId}>
          {b.sentences[0]?.target}:{previews.get(b.blockId)?.[0]?.target}
          {";"}
        </p>
      ))}
    </>
  );
}

it("isolates previews by block and connection without replacing saved text", async () => {
  vi.useFakeTimers();
  type Receive = Parameters<typeof api.translationStream>[2];
  const streams: { receive: Receive; close: () => void }[] = [];
  vi.mocked(api.translationStream).mockImplementation(
    (_id, signal, receive) =>
      new Promise<void>((close) => {
        streams.push({ receive, close });
        signal.addEventListener("abort", () => close(), { once: true });
      }),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  const row = (blockId: string, target: string, sequence: number) => ({
    blockId,
    sourceHash: "hash",
    sentences: target ? [{ source: "Text", target }] : [],
    sequence,
  });
  const snapshot = {
    event: "snapshot" as const,
    data: [
      { ...row("a", "old", 0), status: "complete" as const },
      { ...row("b", "", 0), status: "running" as const },
    ],
  };
  try {
    await act(async () => root.render(<PreviewFixture id="one" />));
    const first = streams[0]!.receive;
    await act(async () => {
      first(snapshot);
      first({ event: "preview", data: row("a", "temporary", 1) });
      first({ event: "preview", data: row("b", "other", 2) });
    });
    expect(host.textContent).toBe("old:temporary;:other;");
    await act(async () => {
      first({ event: "preview", data: row("a", "", 3) });
      first({ event: "preview", data: row("a", "retry", 4) });
      first({ event: "preview", data: row("a", "", 3) });
      first({
        event: "translation",
        data: {
          ...row("a", "old", 5),
          status: "complete",
          conversionOnly: true,
        },
      });
      first({
        event: "preview",
        data: { ...row("b", "wrong", 3), sourceHash: "other" },
      });
    });
    expect(host.textContent).toBe("old:retry;:other;");
    await act(async () => {
      first({
        event: "translation",
        data: { ...row("a", "success", 6), status: "complete" },
      });
      first({ event: "preview", data: row("a", "late", 4) });
      first({
        event: "translation",
        data: { ...row("a", "stale", 5), status: "failed" },
      });
    });
    expect(host.textContent).toBe("success:;:other;");
    await act(async () => streams[0]!.close());
    expect(host.textContent).toBe("success:;:;");
    await act(async () => vi.advanceTimersByTimeAsync(500));
    await act(async () => {
      streams[1]!.receive(snapshot);
      streams[1]!.receive({ event: "preview", data: row("a", "live", 1) });
      first({ event: "preview", data: row("a", "late", 7) });
    });
    expect(host.textContent).toBe("old:live;:;");
    await act(async () =>
      streams[1]!.receive({ event: "preview", data: row("a", "", 2) }),
    );
    expect(host.textContent).toBe("old:;:;");
    await act(async () =>
      streams[1]!.receive({ event: "preview", data: row("b", "live", 3) }),
    );
    await act(async () => root.render(<PreviewFixture id="two" />));
    await act(async () => streams[1]!.receive(snapshot));
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});
