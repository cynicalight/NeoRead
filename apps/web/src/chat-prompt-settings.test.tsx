// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatPromptSettings } from "./ChatPromptSettings";

it("keeps a failed reset editable and applies successful saved chat preferences", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ChatPromptSettings
          value="先给结论，再展开细节"
          disabled={false}
          onSave={save}
        />,
      ),
    );
    const reset = () =>
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "恢复默认",
      )!;
    const submit = () =>
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "保存提示词",
      )!;
    expect(submit().disabled).toBe(true);
    await act(async () => reset().click());
    expect(save).toHaveBeenLastCalledWith("");
    expect(host.querySelector("textarea")?.value).toBe("先给结论，再展开细节");
    save.mockResolvedValueOnce(true);
    await act(async () => reset().click());
    expect(host.querySelector("textarea")?.value).toBe("");
    await act(async () =>
      root.render(
        <ChatPromptSettings
          value="中文附英文，必要时画图"
          disabled={true}
          onSave={save}
        />,
      ),
    );
    expect(host.querySelector("textarea")?.value).toBe(
      "中文附英文，必要时画图",
    );
    expect([...host.querySelectorAll("button")].every((b) => b.disabled)).toBe(
      true,
    );
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
