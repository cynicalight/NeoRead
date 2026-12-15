// @vitest-environment jsdom
import { it, expect } from "vitest";
import type { ResearchProject, ResearchHit } from "@neoread/core";
import { paper } from "../papers/fixtures";
import { setLanguage } from "../i18n";
import { researchDraft } from "./ResearchProjects";

const doc = paper({ id: "one", title: "VideoMAE", library: "papers" });
const source = {
  documentId: "one",
  revision: "r1",
  text: "A quote",
  label: "p. 6",
} as ResearchHit;
const p: ResearchProject = {
  id: "p",
  version: 1,
  name: "Long video",
  criteria: "Keep the model fixed",
  documentIds: ["one"],
  questions: [],
  memories: [
    { id: "1", text: "Maybe", kind: "hypothesis" },
    { id: "2", text: "Recall improved", kind: "finding", source },
  ],
};
it("includes only selected, current memories in a new scoped draft", () => {
  const draft = researchDraft(
    p,
    [doc, paper({ id: "two" })],
    { one: "r1" },
    "Compare",
  );
  expect(draft.documentIds).toEqual(["one"]);
  expect(draft.libraries).toEqual(["papers"]);
  expect(draft.prompt).toContain("Recall improved");
  expect(draft.prompt).toContain("VideoMAE");
  expect(draft.prompt).toContain("假设");
  expect(
    researchDraft(p, [doc], { one: "new" }, "Compare").prompt,
  ).not.toContain("Recall improved");
  expect(
    researchDraft({ ...p, memories: [] }, [doc], { one: "r1" }, "Compare")
      .prompt,
  ).not.toContain("Maybe");
});
it("never starts a project task with the whole library by accident", () => {
  expect(() => researchDraft(p, [], {}, "Compare")).toThrow();
  expect(() =>
    researchDraft({ ...p, documentIds: [] }, [doc], {}, "Compare"),
  ).toThrow();
});

it("uses the chosen language for project prompts without translating the user's notes", async () => {
  await setLanguage("en");
  try {
    const { prompt } = researchDraft(p, [doc], { one: "r1" }, "Compare");
    expect(prompt).toContain("Research project · Long video");
    expect(prompt).toContain("Hypothesis · Maybe");
    expect(prompt).toContain("Verified · Recall improved");
    expect(prompt).toContain("Answer only from the selected sources");
  } finally {
    await setLanguage("zh");
  }
});
