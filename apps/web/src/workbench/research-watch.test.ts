import { expect, it } from "vitest";
import type { ResearchProject, Document } from "@neoread/core";
import { paper } from "../papers/fixtures";
import { createResearchWatch } from "./research-watch";

const project: ResearchProject = {
  id: "p",
  version: 1,
  name: "Private name",
  criteria: "Private criteria",
  documentIds: ["doc"],
  questions: [],
  memories: [{ id: "m", kind: "hypothesis", text: "Unpublished finding" }],
};
const docs: Document[] = [paper({ id: "doc", library: "papers" })];
it("only places the reviewed public search terms in the weekly automation prompt", () => {
  const watch = createResearchWatch(
    project,
    docs,
    " temporal grounding ",
    undefined,
  );
  expect(watch.prompt).toContain("temporal grounding");
  expect(watch.prompt).not.toMatch(/Private|Unpublished/);
  expect(watch.rule.kind).toBe("weekly");
  expect(watch.documentIds).toEqual(["doc"]);
  expect(watch.libraries).toEqual(["papers"]);
  expect(watch.target).toBe("reuse");
});
it("does not silently allow unrestricted research watches", () => {
  expect(() => createResearchWatch(project, [], "test", undefined)).toThrow();
  expect(() => createResearchWatch(project, docs, " ", undefined)).toThrow();
  expect(() =>
    createResearchWatch(
      { ...project, documentIds: [] },
      docs,
      "test",
      undefined,
    ),
  ).toThrow();
});
