// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BlockActions, setNotedFigure } from "./BlockActions";

it("offers to delete a figure's note only while the reader says it has one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onAction = vi.fn();
  const figure = { id: "f", image: "f.png" };
  const button = () =>
    host.querySelector<HTMLElement>('[data-block-action="removeNote"]');
  await act(async () =>
    root.render(<BlockActions block={figure} onAction={onAction} />),
  );
  expect(button()).toBeNull();
  let clear = () => {};
  await act(async () => {
    clear = setNotedFigure((block) => block === figure);
  });
  await act(async () => button()!.click());
  expect(onAction).toHaveBeenCalledExactlyOnceWith(figure, "removeNote");
  // A paragraph never offers it.
  await act(async () =>
    root.render(<BlockActions block={{ id: "p" }} onAction={onAction} />),
  );
  expect(button()).toBeNull();
  await act(async () =>
    root.render(<BlockActions block={figure} onAction={onAction} />),
  );
  await act(async () => clear());
  expect(button()).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

it("offers quoting an image block into chat, but not on text paragraphs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onAction = vi.fn();
  const figure = { id: "f", image: "f.png" };
  const attachButton = () =>
    host.querySelector<HTMLButtonElement>('[data-block-action="attach"]');
  await act(async () =>
    root.render(<BlockActions block={figure} onAction={onAction} />),
  );
  expect(attachButton()?.getAttribute("aria-label")).toBe("引用此图");
  await act(async () => attachButton()!.click());
  expect(onAction).toHaveBeenCalledExactlyOnceWith(figure, "attach");
  await act(async () =>
    root.render(<BlockActions block={{ id: "p" }} onAction={onAction} />),
  );
  expect(attachButton()).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});
