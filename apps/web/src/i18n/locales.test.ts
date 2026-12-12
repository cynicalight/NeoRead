// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { currentLanguage, setLanguage, t } from "./index";

const root = join(__dirname, "..");
const localeDir = join(__dirname, "locales/en");

const english: Record<string, string> = {};
const owners = new Map<string, string>();
for (const file of readdirSync(localeDir)) {
  const entries = JSON.parse(readFileSync(join(localeDir, file), "utf8"));
  for (const [key, value] of Object.entries<string>(entries)) {
    if (owners.has(key))
      throw new Error(`"${key}" is in both ${owners.get(key)} and ${file}`);
    owners.set(key, file);
    english[key] = value;
  }
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Chinese text passed to t() as a string literal: the keys English must have. */
function usedKeys() {
  const keys = new Map<string, string>();
  const literal =
    /(?:\bt\(|\bi18nKey=)\s*(?:"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/g;
  for (const path of sources(root)) {
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(literal)) {
      const key =
        match[1] !== undefined
          ? (JSON.parse(`"${match[1]}"`) as string)
          : (match[2] ?? "");
      if (/\p{Script=Han}/u.test(key)) keys.set(key, path);
    }
  }
  return keys;
}

it("has an English text for every Chinese key the interface uses", () => {
  const missing = [...usedKeys()]
    .filter(([key]) => !english[key])
    .map(([key, path]) => `${path.slice(root.length + 1)}: ${key}`);
  expect(missing).toEqual([]);
});

it("keeps every interpolation placeholder in the English text", () => {
  const placeholders = (text: string) =>
    [...text.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}/g)].map((m) => m[1]).sort();
  const broken = Object.entries(english)
    .filter(
      ([key, value]) =>
        !key.match(/_(one|other)$/) &&
        placeholders(key).join() !== placeholders(value).join(),
    )
    .map(([key]) => key);
  expect(broken).toEqual([]);
});

it("returns the Chinese key in Chinese and the English text in English", async () => {
  expect(currentLanguage()).toBe("zh");
  const [key, value] = Object.entries(english).find(
    ([key]) => !key.includes("{{") && !key.match(/_(one|other)$/),
  ) ?? ["未登记的文案", ""];
  expect(t(key)).toBe(key);
  if (!value) return;
  await setLanguage("en");
  try {
    expect(t(key)).toBe(value);
  } finally {
    await setLanguage("zh");
  }
});

it("keeps the latest language when an earlier switch to English finishes later", async () => {
  const english = setLanguage("en");
  await setLanguage("zh");
  await english;
  expect(currentLanguage()).toBe("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
});
