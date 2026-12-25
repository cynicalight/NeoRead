// @vitest-environment jsdom
import {
  act,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { APIProfile } from "@neoread/core";
import {
  APIAgentForm,
  isInsecureHTTPURL,
  isInvalidAPIURL,
} from "./APIAgentForm";

vi.mock("@neoread/api", () => ({ randomUUID: () => "test-id" }));
vi.mock("./i18n", () => ({ t: (key: string) => key }));
vi.mock("lucide-react", () => ({ Plus: () => null }));
vi.mock("@neoread/ui/components/input", () => ({
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
}));
vi.mock("@neoread/ui/components/button", () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));
vi.mock("@neoread/ui/components/tabs", () => ({
  Tabs: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TabsList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TabsTrigger: ({
    children,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));
vi.mock("@neoread/ui/components/checkbox", () => ({
  Checkbox: ({
    checked,
    onCheckedChange,
    id,
    disabled,
  }: {
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    id?: string;
    disabled?: boolean;
  }) => (
    <input
      id={id}
      type="checkbox"
      checked={!!checked}
      disabled={disabled}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("@neoread/ui/components/alert-dialog", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    AlertDialog: Box,
    AlertDialogContent: Box,
    AlertDialogFooter: Box,
    AlertDialogHeader: Box,
    AlertDialogTitle: Box,
    AlertDialogDescription: Box,
    AlertDialogTrigger: Box,
  };
});
vi.mock("@neoread/ui/components/select", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Select: Box,
    SelectContent: Box,
    SelectItem: Box,
    SelectTrigger: Box,
    SelectValue: Box,
  };
});

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const profile = (overrides: Partial<APIProfile> = {}): APIProfile => ({
  id: "",
  name: "",
  url: "",
  hasKey: false,
  ...overrides,
});

const baseURL = () =>
  host.querySelector('input[aria-label="Base URL"]') as HTMLInputElement;
const saveButton = () =>
  host.querySelector('button[type="submit"]') as HTMLButtonElement;
const checkbox = () =>
  host.querySelector('input[type="checkbox"]') as HTMLInputElement | null;

async function typeURL(value: string) {
  const element = baseURL();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("detects non-loopback plain HTTP addresses", () => {
  expect(isInsecureHTTPURL("https://api.example.com/v1")).toBe(false);
  expect(isInsecureHTTPURL("http://localhost:8080/v1")).toBe(false);
  expect(isInsecureHTTPURL("http://127.0.0.1:8080/v1")).toBe(false);
  expect(isInsecureHTTPURL("http://[::1]:8080/v1")).toBe(false);
  expect(isInsecureHTTPURL("http://192.168.1.5:8080/v1")).toBe(true);
  expect(isInsecureHTTPURL("not a url")).toBe(false);
});

it("detects addresses the server rejects", () => {
  expect(isInvalidAPIURL("https://api.example.com/v1")).toBe(false);
  expect(isInvalidAPIURL("http://192.168.1.5:8080/v1")).toBe(false);
  expect(isInvalidAPIURL("")).toBe(false);
  expect(isInvalidAPIURL("http://user:pass@192.168.1.5:8080/v1")).toBe(true);
  expect(isInvalidAPIURL("http://192.168.1.5:8080/v1?token=1")).toBe(true);
  expect(isInvalidAPIURL("https://api.example.com/v1#frag")).toBe(true);
  expect(isInvalidAPIURL("api.example.com/v1")).toBe(true);
  expect(isInsecureHTTPURL("http://user:pass@192.168.1.5:8080/v1")).toBe(false);
});

it("requires explicit confirmation before saving a plain-HTTP address", async () => {
  const onSave = vi.fn(async () => true);
  await act(async () =>
    root.render(
      <APIAgentForm profile={profile()} disabled={false} onSave={onSave} />,
    ),
  );
  await typeURL("http://192.168.1.5:8080/v1");
  expect(checkbox()).not.toBeNull();
  expect(checkbox()!.checked).toBe(false);
  expect(saveButton().disabled).toBe(true);
  await act(async () => checkbox()!.click());
  expect(saveButton().disabled).toBe(false);
  await act(async () => {
    baseURL().form!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "http://192.168.1.5:8080/v1",
      allowInsecureHTTP: true,
    }),
  );
});

it("does not carry a saved confirmation to a different address", async () => {
  const saved = profile({
    id: "lan",
    name: "LAN",
    url: "http://192.168.1.5:8080/v1",
    allowInsecureHTTP: true,
  });
  const onSave = vi.fn(async () => true);
  await act(async () =>
    root.render(
      <APIAgentForm profile={saved} disabled={false} onSave={onSave} />,
    ),
  );
  expect(checkbox()!.checked).toBe(true);
  await typeURL("http://192.168.1.6:8080/v1");
  expect(checkbox()!.checked).toBe(false);
  expect(saveButton().disabled).toBe(true);
  await typeURL("https://api.example.com/v1");
  expect(checkbox()).toBeNull();
  expect(saveButton().disabled).toBe(false);
});

it("flags invalid addresses before asking for plain-HTTP confirmation", async () => {
  const onSave = vi.fn(async () => true);
  await act(async () =>
    root.render(
      <APIAgentForm profile={profile()} disabled={false} onSave={onSave} />,
    ),
  );
  for (const url of [
    "http://user:pass@192.168.1.5:8080/v1",
    "http://192.168.1.5:8080/v1?token=1",
    "https://api.example.com/v1#frag",
  ]) {
    await typeURL(url);
    expect(checkbox()).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "API 地址无效",
    );
  }
  await typeURL("http://192.168.1.5:8080/v1");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(checkbox()).not.toBeNull();
});
