// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Gemini, Zhipu } from "@lobehub/icons";
import { ProviderIcon } from "./ProviderIdentity";

it.each([
  ["api", "gemini-4-argon", "Gemini 4 Argon", Gemini.title],
  ["api", "gemini-2.5-flash", "Gemini 2.5 Flash", Gemini.title],
  ["api", "gemma-3-27b-it", "Gemma 3 27B", Gemini.title],
  ["api", "glm-5.3-flash", "GLM-5.3 Flash", Zhipu.title],
])("renders the brand avatar for %s %s", (provider, id, name, title) => {
  const icon = renderToStaticMarkup(
    <ProviderIcon provider={provider} model={{ id, name }} />,
  );
  expect(icon).toContain(`aria-label="${title}"`);
});
