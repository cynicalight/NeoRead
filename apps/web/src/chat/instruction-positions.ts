import type { ChatStreamEvent } from "@neoread/api";
import type {
  ChatRunInstruction,
  ToolActivity,
  WorkTimelinePart,
} from "@neoread/core";

type Position = {
  content: number;
  draft: number;
  reasoning: number;
  commentary: number;
  tools: number;
};

const start: Position = {
  content: 0,
  draft: 0,
  reasoning: 0,
  commentary: 0,
  tools: 0,
};

export type InstructionPositions = ReadonlyMap<string, Position>;

// The first event for an instruction marks its place, not the later delivery ACK.
// The same ordered SSE events are available for both live and saved runs.
export class InstructionJournal {
  positions: InstructionPositions = new Map();
  private cursor = { ...start };
  private toolIds = new Set<string>();
  private work = false;

  receive(event: ChatStreamEvent) {
    const previous = this.positions;
    switch (event.event) {
      case "status":
        if (event.data.workTimeline) {
          this.work = true;
          for (const part of event.data.workTimeline) {
            if (part.kind === "tool") this.toolIds.add(part.toolId);
            else this.cursor[part.kind] += part.text.length;
          }
          this.cursor.tools = this.toolIds.size;
        }
        break;
      case "tool":
        this.toolIds.add(event.data.id);
        this.cursor.tools = this.toolIds.size;
        break;
      case "reasoning":
        this.cursor.reasoning += event.data.text.length;
        break;
      case "draft":
        if (event.data.reset) this.finishDraft(this.work && !!event.data.keep);
        else this.cursor.draft += event.data.text.length;
        break;
      case "delta":
        this.finishDraft(false);
        this.cursor.content += event.data.text.length;
        break;
      case "run_instruction":
        if (!this.positions.has(event.data.id)) {
          const next = new Map(this.positions);
          next.set(event.data.id, { ...this.cursor });
          this.positions = next;
        }
        break;
      case "activity":
      case "approval":
      case "approval_end":
      case "done":
      case "error":
      case "fallback":
      case "read_sources":
      case "sources":
        break;
    }
    return previous !== this.positions;
  }

  private finishDraft(keep: boolean) {
    if (!this.cursor.draft) return;
    if (keep) this.cursor.commentary += this.cursor.draft;
    this.cursor.draft = 0;
    let next: Map<string, Position> | undefined;
    for (const [id, cut] of this.positions) {
      if (!cut.draft) continue;
      (next ??= new Map(this.positions)).set(id, {
        ...cut,
        commentary: cut.commentary + (keep ? cut.draft : 0),
        draft: 0,
      });
    }
    if (next) this.positions = next;
  }
}

type Output = {
  content: string;
  draft: string;
  reasoning: string;
  tools: ToolActivity[] | undefined;
  timeline: readonly WorkTimelinePart[] | undefined;
};

type Section = Omit<Output, "timeline"> & {
  timeline: WorkTimelinePart[] | undefined;
};

export function splitSteeredOutput(
  output: Output,
  instructions: readonly ChatRunInstruction[],
  positions: InstructionPositions | undefined,
) {
  const pieces: (Section & { instruction: ChatRunInstruction })[] = [];
  let previous = start;
  for (const instruction of instructions) {
    const cut = positions?.get(instruction.id) ?? previous;
    pieces.push({
      instruction,
      content: output.content.slice(previous.content, cut.content),
      draft: output.draft.slice(previous.draft, cut.draft),
      reasoning: output.reasoning.slice(previous.reasoning, cut.reasoning),
      tools: output.tools?.slice(previous.tools, cut.tools),
      timeline: output.timeline && [],
    });
    previous = cut;
  }
  const tail: Section = {
    content: output.content.slice(previous.content),
    draft: output.draft.slice(previous.draft),
    reasoning: output.reasoning.slice(previous.reasoning),
    tools: output.tools?.slice(previous.tools),
    timeline: output.timeline && [],
  };
  if (output.timeline?.length) {
    const toolIndices = new Map(output.tools?.map(({ id }, index) => [id, index]));
    const textOffsets = { reasoning: 0, commentary: 0 };
    for (const part of output.timeline) {
      if (part.kind === "tool") {
        const index = toolIndices.get(part.toolId);
        const piece =
          index === undefined
            ? undefined
            : pieces.find(
                ({ instruction }) =>
                  (positions?.get(instruction.id)?.tools ?? 0) > index,
              );
        ((piece ?? tail).timeline ??= []).push(part);
        continue;
      }
      const offset = textOffsets[part.kind];
      textOffsets[part.kind] += part.text.length;
      let from = 0;
      for (const piece of pieces) {
        if (from >= part.text.length) break;
        const end =
          (positions?.get(piece.instruction.id)?.[part.kind] ?? 0) - offset;
        if (end <= from) continue;
        const text = part.text.slice(from, end);
        (piece.timeline ??= []).push(
          text.length === part.text.length ? part : { ...part, text },
        );
        from = end;
      }
      if (from < part.text.length)
        (tail.timeline ??= []).push(
          from === 0 ? part : { ...part, text: part.text.slice(from) },
        );
    }
  }
  return { pieces, tail };
}
