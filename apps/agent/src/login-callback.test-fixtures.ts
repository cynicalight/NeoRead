import { expect } from "vitest";

// The SDK first tries its forwarding-friendly port, then asks the OS for a
// free one if another login already owns it. Both paths must finish in order.
export function expectLoginCallback(
  events: { stage: string; callbackPort?: number }[],
  redirectPort: number,
  occupied: { reasonCode: string; error?: { code: string }; systemCode?: string },
) {
  const preferred = 53692;
  const fallback = events[1]?.stage === "listen_failed";
  expect(redirectPort).toBeGreaterThan(0);
  if (!fallback) expect(redirectPort).toBe(preferred);
  expect(events).toMatchObject([
    { stage: "listen_start", callbackPort: preferred },
    ...(fallback
      ? [
          { stage: "listen_failed", callbackPort: preferred, ...occupied },
          { stage: "listen_start", callbackPort: 0 },
        ]
      : []),
    ...["listening", "received", "accepted", "completed", "close_requested"].map(
      (stage) => ({ stage, callbackPort: redirectPort }),
    ),
  ]);
}
