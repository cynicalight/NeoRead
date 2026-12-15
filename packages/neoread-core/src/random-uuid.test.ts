import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "./random-uuid";

const v4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => vi.restoreAllMocks());

it("uses crypto.randomUUID when the context provides it", () => {
  const native = vi
    .spyOn(crypto, "randomUUID")
    .mockReturnValue("11111111-1111-4111-8111-111111111111");
  expect(randomUUID()).toBe("11111111-1111-4111-8111-111111111111");
  expect(native).toHaveBeenCalledOnce();
});

it("builds a v4 UUID from getRandomValues outside a secure context", () => {
  // Plain http on a non-loopback host has no crypto.randomUUID.
  vi.stubGlobal("crypto", {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  });
  try {
    const ids = new Set(Array.from({ length: 200 }, () => randomUUID()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(v4);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("sets the version and variant bits whatever the random bytes are", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: <T extends ArrayBufferView>(array: T) => {
      new Uint8Array(array.buffer).fill(0xff);
      return array;
    },
  });
  try {
    expect(randomUUID()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  } finally {
    vi.unstubAllGlobals();
  }
});
