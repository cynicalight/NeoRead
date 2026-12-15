import { expect, it } from "vitest";
import { noteColorName, parseNoteTag } from "./note-html";

it("accepts the whitelisted color tags", () => {
  expect(parseNoteTag('<span style="color:#e8746b">')).toEqual({
    tag: "span",
    closing: false,
    color: "#e8746b",
  });
  expect(parseNoteTag('<SPAN style=" color : #ABC ; ">')).toEqual({
    tag: "span",
    closing: false,
    color: "#abc",
  });
  expect(parseNoteTag("<mark>")).toEqual({ tag: "mark", closing: false });
  expect(parseNoteTag('<mark style="background-color:#6cc58c">')).toEqual({
    tag: "mark",
    closing: false,
    color: "#6cc58c",
  });
  expect(parseNoteTag("</span>")).toEqual({ tag: "span", closing: true });
  expect(parseNoteTag("</MARK >")).toEqual({ tag: "mark", closing: true });
  expect(noteColorName("#E6B94C")).toBe("yellow");
  expect(noteColorName("#123456")).toBeUndefined();
});

it.each([
  '<span style="color:red;background:url(javascript:alert(1))">',
  '<span style="color:red">',
  '<span onclick="alert(1)">',
  '<span style="color:#fff" onmouseover="alert(1)">',
  '<span onmouseover="alert(1)" style="color:#fff">',
  '<mark style="background-color:expression(alert(1))">',
  '<mark style="color:#fff">',
  '<span style="background-color:#fff">',
  "<span>",
  "<span style='color:#fff'>",
  "<span style=color:#fff>",
  '<span style="color:&#35;fff">',
  '<span style="color:#ffff">',
  '<span style="color:#fff;color:#000">',
  "<img src=x onerror=alert(1)>",
  "<script>",
  "<svg onload=alert(1)>",
  "<span",
])("rejects %s", (raw) => {
  expect(parseNoteTag(raw)).toBeNull();
});
