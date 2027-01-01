// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import { NoteTemplateSettings } from "./NoteTemplateSettings";

vi.mock("@neoread/api", () => ({
  api: { noteTemplates: vi.fn(), saveNoteTemplates: vi.fn() },
}));
vi.mock("./diagnostics", () => ({ reportDiagnostic: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (el) => el.textContent === label || el.ariaLabel === label,
  )!;
const click = (label: string) => act(async () => button(label).click());
function fill(selector: string, text: string) {
  const field = document.querySelector(selector)!;
  Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(field),
    "value",
  )!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

it("protects unread preferences and keeps default selection consistent through edits", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const first = { name: "研读", body: "## 问题" };
  const second = { name: "摘记", body: "  > 引用  \n" };
  const save = vi
    .mocked(api.saveNoteTemplates)
    .mockImplementation(async (value) => value);
  vi.mocked(api.noteTemplates)
    .mockResolvedValueOnce({ templates: [], defaultName: "missing" })
    .mockResolvedValueOnce({ templates: [first], defaultName: "" });
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <NoteTemplateSettings />
        </StrictMode>,
      ),
    );
    expect(button("添加模板").disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
    await click("重试");
    await click("添加模板");
    await act(async () => fill("input", first.name));
    await act(async () => fill("textarea", second.body));
    expect(button("保存").disabled).toBe(true);
    await act(async () => fill("input", second.name));
    save.mockRejectedValueOnce(new Error("offline"));
    await click("保存");
    expect(document.querySelector("textarea")?.value).toBe(second.body);
    await click("保存");
    expect(save).toHaveBeenLastCalledWith({
      templates: [first, second],
      defaultName: "",
    });
    await click("设为默认");
    expect(save).toHaveBeenLastCalledWith({
      templates: [first, second],
      defaultName: first.name,
    });
    await click("取消默认");
    expect(save).toHaveBeenLastCalledWith({
      templates: [first, second],
      defaultName: "",
    });
    await click("设为默认");
    await click("编辑 研读");
    await act(async () => fill("input", "新名称"));
    await click("保存");
    expect(save).toHaveBeenLastCalledWith({
      templates: [{ ...first, name: "新名称" }, second],
      defaultName: "新名称",
    });
    await click("删除 新名称");
    expect(save).toHaveBeenLastCalledWith({
      templates: [second],
      defaultName: "",
    });
    await click("添加模板");
    await act(async () => fill("input", first.name));
    await act(async () => fill("textarea", first.body));
    save.mockRejectedValueOnce({ status: 409 });
    await click("保存");
    expect(button("保存").disabled).toBe(true);
    const other = { name: "另一窗口", body: "new" };
    vi.mocked(api.noteTemplates).mockResolvedValueOnce({
      templates: [second, other],
      defaultName: other.name,
      revision: "fresh",
    });
    await click("重新读取模板");
    expect(document.querySelector("textarea")?.value).toBe(first.body);
    await click("保存");
    expect(save).toHaveBeenLastCalledWith({
      templates: [second, other, first],
      defaultName: other.name,
      revision: "fresh",
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
