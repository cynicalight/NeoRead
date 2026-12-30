import { expect, it } from "vitest";
import { parseNeoReadLink, neoreadLink } from "./neoread-link";

const id = "0123456789abcdef0123456789abcdef";
it("round-trips document, annotation, page and EPUB chapter targets", () => {
  for (const target of [
    { id },
    { id, annotation: "fedcba9876543210fedcba9876543210" },
    { id, page: 12 },
    { id, href: "OEBPS/Text/chapter03.xhtml" },
    { id, href: "Text/part(1).xhtml#sec2", block: "ch3-b4" },
  ]) {
    const encoded = neoreadLink(target);
    expect(encoded).not.toMatch(/[()]/);
    expect(parseNeoReadLink(encoded)).toEqual(target);
  }
});
it("rejects links exported with the old scheme", () => {
  expect(neoreadLink({ id })).toBe(`neoread://open?id=${id}`);
  expect(parseNeoReadLink(`reader://open?id=${id}&page=3`)).toBeNull();
});
it("rejects other schemes, actions and malformed parameters", () => {
  for (const link of [
    `https://open?id=${id}`,
    `neoread://delete?id=${id}`,
    "neoread://open?id=../../etc",
    "not a link",
  ])
    expect(parseNeoReadLink(link)).toBeNull();
  expect(
    parseNeoReadLink(`neoread://open?id=${id}&annotation=x&page=-1&extra=1`),
  ).toEqual({ id });
  for (const bad of [
    `neoread://open?id=${id}&href=../secret.xhtml`,
    `neoread://open?id=${id}&href=OEBPS/%2e%2e/secret.xhtml`,
    `neoread://open?id=${id}&href=javascript:alert(1)`,
    `neoread://open?id=${id}&href=/abs.xhtml`,
    `neoread://open?id=${id}&block=orphan-block`,
  ])
    expect(parseNeoReadLink(bad)).toEqual({ id });
  expect(
    parseNeoReadLink(`neoread://open?id=${id}&href=ch1.xhtml&block=bad%20id`),
  ).toEqual({ id, href: "ch1.xhtml" });
});
