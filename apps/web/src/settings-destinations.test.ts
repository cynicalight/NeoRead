// @vitest-environment jsdom
import { expect, it } from "vitest";
import { setLanguage } from "./i18n";
import {
  searchSettingsDestinations,
  settingsDestinations,
  settingsTabLabels,
} from "./settings-destinations";

const ids = (query: string) =>
  searchSettingsDestinations(query).map((destination) => destination.id);

it("finds a block by its name and by an English term only settings use", () => {
  expect(ids("诊断")).toContain("settings-logs");
  expect(ids("easyscholar")).toEqual(["settings-journal-rank"]);
  expect(ids("agent")[0]).toBe("settings-agent-connection");
});

it("ranks blocks of a named tab after blocks that match the words", () => {
  const [first] = ids("阅读");
  expect(first).toBe("settings-reading-interface");
  expect(ids("阅读")).not.toContain("settings-agent-connection");
});

it("finds regrouped settings in their new tabs", () => {
  expect(ids("划词")[0]).toBe("settings-annotation");
  expect(ids("首语言")[0]).toBe("settings-primary-language");
  expect(ids("表格显示列")).toEqual(["settings-library-display"]);
  expect(ids("ocr")[0]).toBe("settings-ocr");
  expect(ids("gpu")[0]).toBe("settings-gpu");
  expect(ids("问答提示词")[0]).toBe("settings-chat-prompt");
  expect(ids("chat prompt")).toContain("settings-chat-prompt");
});

it("ignores blank queries and unknown words", () => {
  expect(searchSettingsDestinations("  ")).toEqual([]);
  expect(searchSettingsDestinations("量子隧穿")).toEqual([]);
});

it("gives every destination a unique element id", () => {
  const unique = new Set(settingsDestinations.map((it) => it.id));
  expect(unique.size).toBe(settingsDestinations.length);
});

it("labels every tab", () => {
  for (const destination of settingsDestinations) {
    expect(settingsTabLabels[destination.tab]).toBeTruthy();
  }
});

it("finds the merged library controls by their English names", async () => {
  for (const query of ["Primary mode", "Bilingual titles", "Table columns"])
    expect(ids(query)).toContain("settings-library-display");
  await setLanguage("en");
  try {
    for (const query of [
      "Primary mode",
      "Bilingual titles",
      "Table columns",
      "Show author names",
    ])
      expect(ids(query)[0]).toBe("settings-library-display");
  } finally {
    await setLanguage("zh");
  }
});
