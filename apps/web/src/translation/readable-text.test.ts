import type { PDFBlock, Processing } from "@neoread/core";
import { expect, it } from "vitest";
import { lacksReadableText } from "./readable-text";

const block = (text: string, image?: string) =>
  ({ id: text, page: 1, label: "text", text, image }) as PDFBlock;
const parsed = { phase: "ready", status: "complete" } as Processing;

it("finds readable text only outside figures once parsing is over", () => {
  expect(lacksReadableText([block("", "fig")], parsed)).toBe(true);
  expect(lacksReadableText([], parsed)).toBe(false);
  expect(lacksReadableText([block("Fig. 1", "fig"), block("·")], parsed)).toBe(
    true,
  );
  expect(lacksReadableText([block("Results")], parsed)).toBe(false);
  expect(lacksReadableText([block("结果")], parsed)).toBe(false);
  expect(lacksReadableText([], undefined)).toBe(false);
  expect(
    lacksReadableText([block("", "fig")], {
      ...parsed,
      phase: "learning",
      status: "running",
    }),
  ).toBe(false);
  expect(
    lacksReadableText([block("", "fig")], { ...parsed, reparsing: true }),
  ).toBe(false);
});
