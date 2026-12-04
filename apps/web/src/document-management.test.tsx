// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LibraryFilterBar, LibraryTagFilters } from "./DocumentManagement";
import {
  filterDocuments,
  initialFilters,
  type LibraryFilters,
} from "./library";
import { paper } from "./papers/fixtures";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("keeps format and reading filters without the retired content type", async () => {
  await act(async () =>
    root.render(
      <LibraryFilterBar
        documents={[]}
        filters={initialFilters}
        onChange={() => {}}
        view="grid"
        onViewChange={() => {}}
        count={0}
      />,
    ),
  );
  expect(host.querySelector('[aria-label="文档类型筛选"]')).toBeNull();
  expect(host.querySelector('[aria-label="文件格式筛选"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="阅读状态筛选"]')).not.toBeNull();
});
it("shows selected tag chips separately and removes one on click", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <LibraryTagFilters
        documents={[]}
        filters={{ ...initialFilters, tags: ["ml", "nlp"] }}
        onChange={onChange}
      />,
    ),
  );
  expect(host.textContent).toContain("同时包含");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="取消筛选 ml"]')!
      .click(),
  );
  expect(onChange).toHaveBeenCalledWith({ ...initialFilters, tags: ["nlp"] });
  await act(async () =>
    root.render(
      <LibraryTagFilters
        documents={[]}
        filters={initialFilters}
        onChange={onChange}
      />,
    ),
  );
  expect(host.textContent).toBe("");
});
it("filters books by the selected tag and displays its original label", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const books = [
    paper({ id: "a", library: "books", tags: ["ΟΣ"] }),
    paper({ id: "b", library: "books", tags: ["ος"] }),
  ];
  const onChange = vi.fn<(filters: LibraryFilters) => void>();
  await act(async () =>
    root.render(
      <LibraryFilterBar
        documents={books}
        filters={initialFilters}
        onChange={onChange}
        view="grid"
        onViewChange={() => {}}
        count={2}
      />,
    ),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="标签筛选（同时包含所选标签）"]',
      )!
      .click(),
  );
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((el) => el.textContent === "ΟΣ")!;
  await act(async () => {
    option.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    option.click();
  });
  const [filters] = onChange.mock.lastCall!;
  expect(filterDocuments(books, "all", "", filters)).toEqual([books[0]]);
  await act(async () =>
    root.render(
      <LibraryTagFilters
        documents={books}
        filters={filters}
        onChange={() => {}}
      />,
    ),
  );
  expect(host.textContent).toContain("ΟΣ");
});
