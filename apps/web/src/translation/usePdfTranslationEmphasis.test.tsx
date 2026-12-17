// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { PDFBlock, ReaderAdapter, TranslationBlock } from "@neoread/core";
import { usePdfTranslationEmphasis } from "./usePdfTranslationEmphasis";
import { reportDiagnostic } from "../diagnostics";

vi.mock("../diagnostics", () => ({ reportDiagnostic: vi.fn() }));

it("reports font read failures once and retries when reading resumes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const read = vi.fn().mockRejectedValue(new Error("private paper title"));
  const adapter = { getPdfTextRuns: read } as unknown as ReaderAdapter;
  const blocks: PDFBlock[] = [
    {
      id: "a",
      page: 1,
      label: "text",
      text: "Title.",
      bounds: { x: 0, y: 0, width: 1, height: 1 },
    },
  ];
  const translations = new Map<string, TranslationBlock>([
    [
      "a",
      {
        blockId: "a",
        status: "complete",
        sourceHash: "h",
        sentences: [{ source: "Title.", target: "标题。" }],
      },
    ],
  ]);
  function Preview({ enabled }: { enabled: boolean }) {
    const value = usePdfTranslationEmphasis(
      "doc",
      adapter,
      enabled,
      1,
      blocks,
      translations,
    );
    return <span>{value.has("a") ? "bold" : "plain"}</span>;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (enabled: boolean) =>
    act(async () => root.render(<Preview enabled={enabled} />));
  try {
    await show(true);
    expect(host.textContent).toBe("plain");
    await show(false);
    await show(true);
    expect(reportDiagnostic).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportDiagnostic).mock.calls[0][0]).toEqual({
      level: "warn",
      event: "pdf.emphasis.font_read_failed",
      detail: "Error",
    });
    read.mockResolvedValueOnce([
      { text: "Title.", x: 0.1, y: 0.1, bold: true },
    ]);
    await show(false);
    await show(true);
    expect(host.textContent).toBe("bold");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
