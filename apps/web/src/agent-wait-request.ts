import type { Processing } from "@neoread/core";
import { create } from "zustand";

/** Counts reader requests to act on the wait, consumed by the notice owner. */
export const useAgentWaitRequest = create<{ count: number }>(() => ({
  count: 0,
}));

/**
 * The reader's own entry to the waiting notice's action, which stays
 * reachable after the notice is closed.
 */
export function requestAgentWaitAction() {
  useAgentWaitRequest.setState((s) => ({ count: s.count + 1 }));
}

/** Text paragraphs and the job wait together; image conversions wait apart. */
export function waitsForAgent(job?: Processing) {
  return job?.status === "waiting" || job?.translating?.status === "waiting";
}
