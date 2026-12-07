import { expect } from "vitest";

export function expectCompletedCallback(
  events: readonly { stage: string; callbackPort?: number }[],
  response: Response,
) {
  const port = Number(new URL(response.url).port);
  // After a bind failure the SDK requests port 0 so the OS picks a free one.
  const attempts =
    events[1]?.stage === "listen_failed"
      ? [
          { stage: "listen_start", callbackPort: expect.any(Number) },
          { stage: "listen_failed", callbackPort: events[0].callbackPort },
          { stage: "listen_start", callbackPort: 0 },
        ]
      : [{ stage: "listen_start", callbackPort: port }];

  expect(events).toMatchObject([
    ...attempts,
    { stage: "listening", callbackPort: port },
    { stage: "received" },
    { stage: "accepted" },
    { stage: "completed" },
    { stage: "close_requested" },
  ]);
}
