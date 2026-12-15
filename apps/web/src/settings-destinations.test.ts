import { expect, it } from "vitest";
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
  expect(first).toBe("settings-reading-interaction");
  expect(ids("阅读")).not.toContain("settings-agent-connection");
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
