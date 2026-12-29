import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "./random-uuid";

const v4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses crypto.randomUUID when the context provides it", () => {
  const native = vi.spyOn(crypto, "randomUUID");
  expect(randomUUID()).toMatch(v4);
  expect(native).toHaveBeenCalledOnce();
});

it("builds a version 4 UUID outside secure contexts", () => {
  // Plain http on a LAN or tailnet address has no crypto.randomUUID.
  const real = crypto;
  const getRandomValues = vi.fn((array: Uint8Array) => real.getRandomValues(array));
  vi.stubGlobal("crypto", { getRandomValues });
  const ids = new Set(Array.from({ length: 200 }, () => randomUUID()));
  expect(getRandomValues).toHaveBeenCalledWith(expect.any(Uint8Array));
  expect(ids.size).toBe(200);
  for (const id of ids) expect(id).toMatch(v4);
});
