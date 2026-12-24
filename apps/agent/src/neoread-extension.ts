import type {
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { AgentRequest } from "./protocol";

export type CallTool = (
  name: string,
  args: unknown,
  signal?: AbortSignal,
  id?: string,
) => Promise<{
  content: ({ type: "text"; text: string } | ImageContent)[];
  details: undefined;
}>;
export type BeforeTool = (
  id: string,
  name: string,
  args: unknown,
  abort?: AbortSignal,
  parent?: string,
) => Promise<void>;

// A kept session must never call back into the turn that created its tools.
type CurrentRun = () => { callTool: CallTool; beforeTool: BeforeTool };
export function hostTools(
  input: AgentRequest,
  currentRun: CurrentRun,
): ToolDefinition[] {
  return input.tools.map((tool) => ({
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: Type.Unsafe(tool.schema),
    // Pi otherwise coerces wrong types and echoes rejected arguments.
    prepareArguments:
      tool.name === "web_search"
        ? (args: unknown) => {
            if (!Value.Check(Type.Unsafe(tool.schema), args))
              throw new Error(
                "invalid_arguments: check web_search fields and limits; omit optional fields if unsure.",
              );
            return args;
          }
        : undefined,
    execute: async (id, args, abort) => {
      const current = currentRun();
      await current.beforeTool(id, tool.name, args, abort);
      return current.callTool(tool.name, args, abort, id);
    },
  }));
}

// Project extensions load before inline factories. Install last so even nested
// calls are reviewed after mutations. Host tools check at execute() instead.
export function workGate(
  tools: ReadonlySet<string>,
  currentRun: CurrentRun,
): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", async (event) => {
      if (tools.has(event.toolName)) return;
      try {
        await currentRun().beforeTool(
          event.toolCallId,
          event.toolName,
          event.input,
          undefined,
          event.parentToolCallId,
        );
      } catch {
        return {
          block: true,
          reason:
            "Operation not approved or interrupted. Do not retry the denied operation. Continue with permitted alternatives.",
        };
      }
    });
  };
}
