import { expect, it } from "vitest";
import { RunDiagnostics } from "./run-diagnostics";

it("keeps only protocol words across split SSE frames and resets per request", async () => {
  const d = new RunDiagnostics();
  d.request("openai-responses");
  d.response(200);
  const wire =
    'event: response.safety.notice\r\ndata: {"type":"response.future.event"}\r\n\r\n';
  const body = new ReadableStream({
    start(controller) {
      for (const c of new TextEncoder().encode(wire))
        controller.enqueue(Uint8Array.of(c));
      controller.close();
    },
  });
  expect(
    await d
      .observe(
        new Response(body, {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .text(),
  ).toBe(wire);
  d.provider({ type: "response.created", response: { status: "in_progress" } });
  d.provider({ type: "response.future.event", message: "PRIVATE" });
  d.assistant("error", false);
  expect(d.snapshot()).toMatchObject({
    providerEvent: "unrecognized",
    unknownSseEvent: "response.safety.notice",
    unknownJsonType: "response.future.event",
    providerStatus: "in_progress",
    reasonCode: "provider_error",
  });
  d.request("openai-responses");
  d.response(200);
  d.provider({ type: "response.alice.secret" });
  d.provider({ type: "response.completed", response: { status: "completed" } });
  expect(d.snapshot()).toMatchObject({
    providerEvent: "response.completed",
    unknownJsonType: "unrecognized",
    unknownSseEvent: undefined,
    providerStatus: "completed",
  });
  expect(JSON.stringify(d.snapshot())).not.toMatch(/alice|PRIVATE|secret/);
});

it.each([
  [{ choices: [{ delta: { refusal: "no" } }] }, "refusal"],
  [{ choices: [{ finish_reason: "content_filter" }] }, "content_policy"],
  [
    { error: { code: "content_policy_violation", message: "PRIVATE" } },
    "content_policy",
  ],
  [{ type: "error", code: "rate_limit_exceeded" }, "rate_limit"],
  [
    { status: "incomplete", incomplete_details: { reason: "content_filter" } },
    "content_policy",
  ],
  [
    { status: "completed", output: [{ content: [{ type: "refusal" }] }] },
    "refusal",
  ],
  [{ stop_reason: "refusal" }, "refusal"],
  [{ promptFeedback: { blockReason: "OTHER" } }, "refusal"],
  [
    {
      choices: [
        {
          message: { content: "content_filter refusal" },
          finish_reason: "stop",
        },
      ],
    },
    "agent_failed",
  ],
] as const)(
  "classifies structured non-stream result %j",
  async (payload, reasonCode) => {
    const d = new RunDiagnostics();
    d.request();
    d.response(200);
    await d.observe(Response.json(payload)).text();
    expect(d.snapshot().reasonCode).toBe(reasonCode);
    expect(JSON.stringify(d.snapshot())).not.toContain("PRIVATE");
  },
);
