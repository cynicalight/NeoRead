// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CommandLineStatus } from "@neoread/core";
import { CommandLineSettings } from "./CommandLineSettings";
import { setLanguage } from "./i18n";

let root: Root;
let host: HTMLDivElement;
const status = (value: Partial<CommandLineStatus>): CommandLineStatus => ({
  supported: true,
  installed: false,
  location: "/usr/local/bin/neoread",
  ...value,
});
function desktop(initial: CommandLineStatus, platform = "darwin") {
  const api = {
    platform,
    commandLine: vi.fn(async () => initial),
    setCommandLine: vi.fn(async (installed: boolean) => ({
      ...initial,
      installed,
    })),
  };
  vi.stubGlobal("neoreadDesktop", api);
  return api;
}
const render = (open = true) =>
  act(async () => {
    root.render(<CommandLineSettings open={open} />);
  });
const button = () => host.querySelector("button")!;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await setLanguage("zh");
  vi.unstubAllGlobals();
});

it("is hidden outside the desktop app", async () => {
  await render();
  expect(host.innerHTML).toBe("");
});

it("installs and uninstalls the command", async () => {
  const api = desktop(status({}));
  await render();
  expect(host.textContent).toContain("可能需要输入密码");
  await act(async () => button().click());
  expect(api.setCommandLine).toHaveBeenCalledWith(true);
  expect(host.textContent).toContain("已安装：/usr/local/bin/neoread");
  expect(button().textContent).toContain("卸载 neoread 命令");
  await act(async () => button().click());
  expect(api.setCommandLine).toHaveBeenLastCalledWith(false);
  expect(button().textContent).toContain("安装 neoread 命令");
});

it("waits until the settings open", async () => {
  const api = desktop(status({}));
  await render(false);
  expect(api.commandLine).not.toHaveBeenCalled();
  expect(button().disabled).toBe(true);
});

it("does not touch another program's reader", async () => {
  desktop(status({ conflict: true }));
  await render();
  expect(button().disabled).toBe(true);
  expect(host.textContent).toContain("已被其他程序占用");
});

it("shows the binary in development builds and errors in place", async () => {
  desktop(
    status({ supported: false, location: "/repo/apps/desktop/bin/neoread" }),
  );
  await render();
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("/repo/apps/desktop/bin/neoread");

  const api = desktop(status({}), "win32");
  api.setCommandLine.mockRejectedValueOnce(new Error("已取消"));
  await render();
  await act(async () => button().click());
  expect(host.querySelector('[role="status"]')?.textContent).toBe("已取消");
});

it.each([
  [
    "zh",
    "将加入当前用户的 PATH",
    "已加入 PATH，新打开的终端可以运行 neoread。",
  ],
  [
    "en",
    "Will be added to the current user's PATH",
    "Added to PATH. Newly opened terminals can run neoread.",
  ],
] as const)(
  "shows the Windows command before and after install (%s)",
  async (language, hint, notice) => {
    await setLanguage(language);
    desktop(status({ location: "C:\\NeoRead\\resources\\bin" }), "win32");
    await render();
    expect(host.querySelector("code")?.textContent).toBe("neoread");
    expect(host.textContent).toContain(hint);
    await act(async () => button().click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe(notice);
  },
);
