import {
  randomUUID,
  RequestError,
  type ChatApproval,
  type ChatApprovalDecision,
  type ChatStreamEvent,
} from "@neoread/api";
import type {
  ChatRun,
  ChatRunInstruction,
  ToolActivity,
  DocumentLocation,
  ImageAttachment,
  LibraryMode,
  Message,
  SourceReference,
  WorkTimelinePart,
} from "@neoread/core";
import {
  InstructionJournal,
  type InstructionPositions,
} from "./instruction-positions";
import { t } from "../i18n";
export type ChatInput = {
  /** Per-turn reading context, independent of the strict library filters. */
  focusedDocumentId?: string;
  webSearch?: boolean;
  approvalPolicy?: ChatRun["approvalPolicy"];
  skill?: string;
  libraries?: LibraryMode[];
  documentIds?: string[];
  /** Stable identity of the question across explicit regeneration attempts. */
  userMessageId?: string;
  readingLocation?: DocumentLocation;
  provider: string;
  prompt: string;
  context: string;
  references: SourceReference[];
  attachments: (ImageAttachment & { file?: File })[];
};

function savedQuestionInput(question: Message, provider: string): ChatInput {
  return {
    userMessageId: question.id,
    focusedDocumentId: question.documentId || undefined,
    provider,
    prompt: question.content,
    context: question.documentId ? question.context ?? "" : "",
    references: question.documentId ? question.references ?? [] : [],
    attachments: question.attachments ?? [],
    readingLocation: question.documentId ? question.readingLocation : undefined,
    // Go omits false in history; omitting it on a request would opt into defaults.
    webSearch: question.webSearch ?? false,
    approvalPolicy: question.chatRun?.approvalPolicy,
    skill: question.skill,
    libraries: question.libraries,
    documentIds: question.documentIds,
  };
}

/**
 * Passages the current attempt of an unsaved answer has actually read. `keys`
 * keeps its identity until it changes, so renderers can memoize on it.
 */
export type LiveReadSources = {
  runId: string;
  attemptId: string;
  keys: readonly string[];
};
type LiveWorkPart = WorkTimelinePart | { kind: "draft"; text: string };

type PendingApproval = {
  request: ChatApproval;
  cancelExpiry: () => void;
  submitting?: boolean;
  error?: string;
};

function clearApprovals(pending: PendingAnswer) {
  if (!pending.approvals) return;
  for (const approval of pending.approvals) approval.cancelExpiry();
  pending.approvals = undefined;
}

export type PendingAnswer = {
  approvals?: PendingApproval[];
  tools?: ToolActivity[];
  workTimeline?: LiveWorkPart[];
  reasoning?: string;
  draft?: string;
  key: string;
  content: string;
  phase:
    | "generating"
    | "syncing"
    | "saved"
    | "incomplete"
    | "unconfirmed"
    | "cancelled";
  notice: string;
  activity?: Extract<ChatStreamEvent, { event: "activity" }>["data"];
  fallback: string;
  input: ChatInput;
  sentAt?: string;
  savedId?: string;
  error?: string;
  errorKind?: string;
  regenerationBlocked?: boolean;
  run?: ChatRun;
  resumable?: boolean;
  reconnectable?: boolean;
  runStatusUnconfirmed?: boolean;
  continuationRejected?: boolean;
  readSources?: LiveReadSources;
  controller: AbortController;
};

function mergeInstructions(
  current: ChatRunInstruction[] | undefined,
  updates: ChatRunInstruction[] | undefined,
) {
  if (!current?.length) return updates;
  if (!updates?.length) return current;
  let merged = current;
  for (const update of updates) {
    const index = merged.findIndex((item) => item.id === update.id);
    const existing = merged[index];
    // Admission can arrive by POST after the stream has already reported delivery.
    if (
      existing &&
      (existing.status !== "queued" || update.status === "queued")
    )
      continue;
    if (merged === current) merged = current.slice();
    if (!existing) merged.push(update);
    else merged[index] = update;
  }
  return merged;
}

function mergeRun(previous: ChatRun | undefined, run: ChatRun) {
  if (previous?.id !== run.id) return run;
  const latest = previous.finishedAt && !run.finishedAt ? previous : run;
  const instructions = mergeInstructions(
    previous.instructions,
    run.instructions,
  );
  return latest.instructions === instructions
    ? latest
    : { ...latest, instructions };
}

function stopPendingAnswer(pending: PendingAnswer) {
  clearApprovals(pending);
  pending.phase = "cancelled";
  pending.notice = "";
  pending.activity = undefined;
  pending.readSources = undefined;
  pending.resumable = false;
  pending.reconnectable = false;
  if (pending.tools?.some((tool) => tool.status === "running"))
    pending.tools = pending.tools.map((tool) =>
      tool.status === "running" ? { ...tool, status: "cancelled" } : tool,
    );
}

function appendWorkText(
  parts: LiveWorkPart[],
  kind: "reasoning" | "draft",
  text: string,
  separate: boolean,
) {
  if (!text) return;
  const last = parts.at(-1);
  if (!separate && last?.kind === kind) {
    parts[parts.length - 1] = { kind, text: last.text + text };
  } else {
    parts.push({ kind, text });
  }
}
export type ChatSnapshot = {
  messages: Message[];
  messageKeys: Record<string, string>;
  pending?: PendingAnswer;
  archived: PendingAnswer[];
  instructionPositions?: Record<string, InstructionPositions>;
  busy: boolean;
  loaded: boolean;
  loadError?: string;
};
export interface ChatTransport {
  messages: (signal: AbortSignal) => Promise<Message[]>;
  latestRun?: (signal?: AbortSignal) => Promise<ChatRun | undefined>;
  continueRun?: (
    run: ChatRun,
    signal: AbortSignal,
    emit: (event: ChatStreamEvent) => void,
    accepted: (run: ChatRun) => void,
  ) => Promise<void>;
  resume?: (
    run: ChatRun,
    signal: AbortSignal,
    emit: (event: ChatStreamEvent) => void,
  ) => Promise<void>;
  replay?: ChatTransport["resume"];
  cancel?: (input: ChatInput, run?: ChatRun) => Promise<unknown>;
  resolveApproval?: (
    run: ChatRun,
    id: string,
    decision: ChatApprovalDecision,
    signal: AbortSignal,
  ) => Promise<unknown>;
  steer?: (
    run: ChatRun,
    instruction: Pick<ChatRunInstruction, "id" | "text">,
    signal: AbortSignal,
  ) => Promise<ChatRunInstruction>;
  stream: (
    focusedDocumentId: string,
    input: ChatInput,
    signal: AbortSignal,
    emit: (event: ChatStreamEvent) => void,
    accepted: (run: ChatRun) => void,
  ) => Promise<void>;
}

/** A conversation outlives its viewers. Only the individual turn owns a focus. */
export class ChatSession {
  private state: ChatSnapshot = {
    messages: [],
    messageKeys: {},
    archived: [],
    busy: false,
    loaded: false,
  };
  private active?: PendingAnswer;
  private cancellation?: { pending: PendingAnswer; done: Promise<void> };
  private query?: AbortController;
  private loading?: Promise<void>;
  private clearedDuringRead?: Set<string>;
  private sendingInstruction?: { pending: PendingAnswer; text: string; done: Promise<void> };
  private listeners = new Set<() => void>();
  private serial = 0;
  private regeneration?: number;
  private alive = true;
  private frame = 0;
  constructor(
    private readonly transport?: ChatTransport,
    readonly sessionId?: string,
  ) {}
  private get io() {
    if (!this.transport) throw new Error(t("对话还没加载好，请重试。"));
    return this.transport;
  }
  get idle() {
    return !this.listeners.size && !this.state.busy && !this.loading;
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(patch: Partial<ChatSnapshot> = {}) {
    this.state = {
      ...this.state,
      ...patch,
      pending: this.active
        ? { ...this.active, workTimeline: this.active.workTimeline?.slice() }
        : undefined,
    };
    for (const listener of this.listeners) listener();
  }
  private flush = () => {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.publish();
  };
  activate() {
    this.alive = true;
  }
  private querySignal() {
    this.query?.abort();
    this.query = new AbortController();
    return AbortSignal.any([this.query.signal, AbortSignal.timeout(15_000)]);
  }
  async load() {
    if (!this.transport || !this.alive || this.state.busy) return;
    return (this.loading ??= this.loadHistory().finally(() => {
      this.loading = undefined;
    }));
  }
  clearDocumentTurns(ids: ReadonlySet<string>) {
    // A history request already in flight can still return pre-deletion rows.
    if (this.loading || this.state.busy) {
      this.clearedDuringRead ??= new Set();
      for (const id of ids) this.clearedDuringRead.add(id);
    }
    const { messages, archived } = this.state;
    const removed = (answer: PendingAnswer) => ids.has(answer.input.focusedDocumentId ?? "");
    const clearActive = this.active && removed(this.active);
    if (!clearActive && !messages.some((m) => ids.has(m.documentId)) && !archived.some(removed))
      return;
    if (clearActive && this.active) {
      clearApprovals(this.active);
      this.active.controller.abort();
      this.active = undefined;
      this.regeneration = undefined;
      if (this.state.busy) this.serial++;
    }
    this.publish({
      messages: messages.filter((message) => !ids.has(message.documentId)),
      archived: archived.filter((answer) => !removed(answer)),
      busy: !clearActive && this.state.busy,
    });
  }
  private checkedHistory(messages: Message[]) {
    if (this.sessionId && messages.some((m) => m.sessionId && m.sessionId !== this.sessionId))
      throw new Error(t("回答状态已更新，请重新加载对话。"));
    const cleared = this.clearedDuringRead;
    this.clearedDuringRead = undefined;
    return cleared ? messages.filter((m) => !cleared.has(m.documentId)) : messages;
  }
  private async loadHistory() {
    const serial = ++this.serial;
    const signal = this.querySignal();
    try {
      const [history, run] = await Promise.all([
        this.io.messages(signal),
        this.io.latestRun?.(signal),
      ]);
      if (this.alive && serial === this.serial) {
        let messages = this.checkedHistory(history);
        if (run) {
          const index = messages.findIndex(
            (message) =>
              message.role === "user" && message.id === run.userMessageId,
          );
          const question = messages[index];
          if (question && this.matchesQuestion(run, question)) {
            const chatRun = question.chatRun?.id === run.id
              ? mergeRun(run, question.chatRun)
              : run;
            if (chatRun !== question.chatRun) {
              messages = messages.slice();
              messages[index] = { ...question, chatRun };
            }
          }
        }
        const last = messages.at(-1);
        const lastRun = last?.chatRun;
        const stopped = lastRun?.status === "cancelled";
        const messageKeys = { ...this.state.messageKeys };
        // Another client may have added a turn since this viewer last mounted.
        // Never attach its run to an earlier question's input, key or partial answer.
        const previous = this.active;
        if (
          previous && last && previous.input.userMessageId !== last.id &&
          previous.savedId !== last.id &&
          (lastRun?.status === "running" ||
            messages.some((m) => m.id === previous.input.userMessageId))
        ) this.active = undefined;
        if (this.active && this.acceptsRun(lastRun, this.active)) {
          this.active.run = mergeRun(this.active.run, lastRun);
          if (stopped) stopPendingAnswer(this.active);
        }
        if (!this.active && last?.role === "user" && !stopped) {
          this.active = {
            key: `question-${last.id}`,
            content: "",
            phase: "incomplete",
            run: last.chatRun,
            notice: t("上一轮回答未完成，可重新生成。"),
            fallback: "",
            input: savedQuestionInput(last, ""),
            controller: new AbortController(),
          };
          messageKeys[last.id] = `${this.active.key}-user`;
        }
        this.publish({
          messages,
          messageKeys,
          loaded: true,
          loadError: undefined,
        });
        void this.restoreInstructionPositions(messages, signal);
        if (
          run && this.io.resume &&
          last?.role === "user" && this.matchesQuestion(run, last) &&
          this.active && this.acceptsRun(run, this.active) &&
          run.status !== "cancelled" &&
          this.active.phase !== "cancelled" &&
          this.current(serial)
        ) {
          void this.generate(
            savedQuestionInput(last, run.provider),
            this.active,
            run,
          );
        }
      }
    } catch (error) {
      if (this.current(serial))
        this.publish({
          loaded: false,
          loadError:
            error instanceof Error
              ? error.message
              : t("暂时无法读取对话记录，请稍后重试。"),
        });
    }
  }
  private async restoreInstructionPositions(
    messages: Message[],
    signal: AbortSignal,
  ) {
    if (!this.io.replay) return;
    // Read liveness again after replay; abort and disposal can race the stream.
    const canRestore = () => !signal.aborted && this.alive;
    for (const { chatRun: run } of messages) {
      if (!canRestore()) return;
      if (
        !run?.instructions?.length ||
        run.status === "running" ||
        this.state.instructionPositions?.[run.id]
      )
        continue;
      const journal = new InstructionJournal();
      const replay = { stopped: false };
      try {
        await this.io.replay(run, signal, (event) => {
          journal.receive(event);
          replay.stopped = event.event === "error";
        });
      } catch {
        // The reader throws after delivering an error terminal; those events still belong to the run.
        if (!replay.stopped) continue;
      }
      if (!canRestore()) return;
      this.publish({
        instructionPositions: {
          ...this.state.instructionPositions,
          [run.id]: journal.positions,
        },
      });
    }
  }
  dispose() {
    this.alive = false;
    this.serial++;
    if (this.active) clearApprovals(this.active);
    this.active?.controller.abort();
    this.query?.abort();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
  private current(serial: number) {
    return this.alive && serial === this.serial;
  }
  async send(input: ChatInput) {
    if (!this.alive || this.state.busy) return;
    if (!this.state.loaded) throw new Error(t("对话还没加载好，请重试。"));
    await this.generate({
      ...structuredClone(input.focusedDocumentId ? input : {
        ...input,
        context: "",
        references: [],
        readingLocation: undefined,
        attachments: input.attachments.filter((item) => item.file || item.id.startsWith("local-")),
      }),
      userMessageId: randomUUID().replaceAll("-", ""),
    });
  }
  private endApproval(pending: PendingAnswer, id: string) {
    const item = pending.approvals?.find((entry) => entry.request.id === id);
    if (!item) return;
    item.cancelExpiry();
    pending.approvals = pending.approvals?.filter((entry) => entry !== item);
    this.flush();
  }
  async resolveApproval(request: ChatApproval, decision: ChatApprovalDecision) {
    const pending = this.active;
    const run = pending?.run;
    const item = pending?.approvals?.find((entry) => entry.request === request);
    if (
      !this.alive || pending?.phase !== "generating" ||
      run?.status !== "running" || !this.io.resolveApproval ||
      !item || item.submitting || (decision === "session" && !request.canRemember)
    ) return;
    if (Date.parse(request.deadline) <= Date.now()) {
      this.endApproval(pending, request.id);
      return;
    }
    const submitting = { ...item, submitting: true, error: undefined };
    pending.approvals = pending.approvals?.map((entry) => entry === item ? submitting : entry);
    this.flush();
    try {
      await this.io.resolveApproval(run, request.id, decision, pending.controller.signal);
    } catch (error) {
      // Another viewer, cancellation or the deadline can settle the request first.
      if (!pending.approvals?.includes(submitting)) return;
      if (!(error instanceof RequestError && error.status === 409)) {
        pending.approvals = pending.approvals.map((entry) => entry === submitting
          ? { ...item, error: t("未能确认审批结果，请重试。") }
          : entry);
        this.flush();
        return;
      }
    }
    this.endApproval(pending, request.id);
  }
  async sendInstruction(text: string): Promise<void> {
    const pending = this.active;
    const run = pending?.run;
    text = text.trim();
    if (
      !this.alive ||
      pending?.phase !== "generating" ||
      run?.status !== "running" ||
      !this.io.steer
    )
      throw new Error(t("当前回答无法接收补充指令。"));
    if (!text) throw new Error(t("请输入补充指令。"));
    const request = this.sendingInstruction;
    if (request?.pending === pending && request.text === text) return request.done;
    const done = this.postInstruction(pending, run, text, this.io.steer);
    const sending = { pending, text, done };
    this.sendingInstruction = sending;
    try {
      await done;
    } finally {
      if (this.sendingInstruction === sending) this.sendingInstruction = undefined;
    }
  }
  private async postInstruction(
    pending: PendingAnswer,
    run: ChatRun,
    text: string,
    steer: NonNullable<ChatTransport["steer"]>,
  ) {
    const serial = this.serial;
    const id = randomUUID().replaceAll("-", "");
    try {
      const instruction = await steer(
        run,
        { id, text },
        pending.controller.signal,
      );
      if (
        this.current(serial) &&
        pending.run?.id === run.id &&
        this.receiveInstruction(pending, instruction)
      )
        this.flush();
    } catch (error) {
      // An accepted stream event is authoritative even when the POST response is lost.
      if (
        !pending.run?.instructions?.some((instruction) => instruction.id === id)
      )
        throw error;
    }
  }
  private receiveInstruction(
    pending: PendingAnswer,
    instruction: ChatRunInstruction,
  ) {
    const run = pending.run;
    if (!run) return false;
    const instructions = mergeInstructions(run.instructions, [instruction]);
    if (instructions === run.instructions) return false;
    pending.run = { ...run, instructions };
    return true;
  }
  /**
   * Counts a request once: new questions, regenerations and continuations.
   * Reattaching to a run that is already going is not a new request.
   */
  private async generate(
    input: ChatInput,
    replacing?: PendingAnswer,
    resumeRun?: ChatRun,
    continuing = false,
  ) {
    const serial = ++this.serial;
    const controller = new AbortController();
    const pending: PendingAnswer = {
      key: replacing?.key ?? `request-${serial}`,
      sentAt:
        replacing?.sentAt ?? resumeRun?.startedAt ?? new Date().toISOString(),
      content: "",
      phase: "generating",
      notice: continuing ? t("正在从已保存的进度继续…") : t("正在阅读上下文…"),
      run: resumeRun,
      tools: continuing
        ? replacing?.tools?.filter((tool) =>
            ["completed", "unavailable", "deferred"].includes(tool.status),
          )
        : undefined,
      workTimeline: continuing
        ? replacing?.workTimeline?.filter((part) => part.kind !== "draft")
        : undefined,
      fallback: "",
      input,
      controller,
    };
    const prior = this.state.pending;
    this.active = pending;
    this.publish({
      pending,
      busy: true,
      archived:
        prior && !prior.savedId && !replacing
          ? [...this.state.archived, prior]
          : this.state.archived,
    });
    const streamState = { terminal: false, received: false };
    let seenApprovals: Set<string> | undefined;
    let nextWorkBlock = false;
    const journal = this.io.steer ? new InstructionJournal() : undefined;
    const accepted = (run: ChatRun) => {
      if (!this.current(serial) || !this.acceptsRun(run, pending)) return;
      pending.run = run;
      this.flush();
    };
    const emit = (event: ChatStreamEvent) => {
      if (
        !this.current(serial) ||
        controller.signal.aborted ||
        streamState.terminal
      )
        return;
      streamState.received = true;
      const placed = journal?.receive(event);
      if (placed && journal && pending.run) {
        this.state = {
          ...this.state,
          instructionPositions: {
            ...this.state.instructionPositions,
            [pending.run.id]: journal.positions,
          },
        };
      }
      if (event.event === "approval_end") {
        (seenApprovals ??= new Set()).add(event.data.id);
        this.endApproval(pending, event.data.id);
        return;
      }
      if (event.event === "approval") {
        const request = event.data;
        const run = pending.run;
        if (
          !this.io.resolveApproval || !this.sessionId ||
          !this.acceptsRun(run, pending) || run.status !== "running" ||
          request.threadId !== this.sessionId || request.turnId !== run.id ||
          seenApprovals?.has(request.id)
        ) return;
        (seenApprovals ??= new Set()).add(request.id);
        const remaining = Date.parse(request.deadline) - Date.now();
        if (remaining <= 0) return;
        // The session outlives either viewer. Expire even while its panel is closed.
        const timer = setTimeout(() => this.endApproval(pending, request.id), remaining);
        pending.approvals = [
          ...(pending.approvals ?? []),
          { request, cancelExpiry: () => clearTimeout(timer) },
        ];
        this.flush();
        return;
      }
      if (event.event === "run_instruction") {
        if (this.receiveInstruction(pending, event.data) || placed)
          this.flush();
        return;
      }
      if (event.event === "done" || event.event === "error" || event.event === "fallback")
        clearApprovals(pending);
      if (event.event === "fallback") pending.readSources = undefined;
      if (event.event === "read_sources") {
        const { runId, attemptId, keys } = event.data;
        if (pending.run && pending.run.id !== runId) return;
        const current = pending.readSources;
        if (current?.runId === runId && current.attemptId === attemptId) {
          // The same attempt only grows; replays and repeats are idempotent.
          const merged = new Set(current.keys);
          for (const key of keys) merged.add(key);
          if (merged.size === current.keys.length) return;
          pending.readSources = { runId, attemptId, keys: [...merged] };
        } else
          pending.readSources = { runId, attemptId, keys: [...new Set(keys)] };
        this.flush();
        return;
      }
      if (event.event === "tool") {
        const tools = [...(pending.tools ?? [])];
        const index = tools.findIndex((t) => t.id === event.data.id);
        if (index < 0) {
          tools.push(event.data);
          if (
            pending.workTimeline &&
            !pending.workTimeline.some(
              (part) => part.kind === "tool" && part.toolId === event.data.id,
            )
          ) {
            pending.workTimeline.push({ kind: "tool", toolId: event.data.id });
          }
        } else tools[index] = event.data;
        pending.tools = tools;
        this.flush();
        return;
      }
      if (event.event === "reasoning") {
        if (pending.workTimeline) {
          appendWorkText(
            pending.workTimeline,
            "reasoning",
            event.data.text,
            nextWorkBlock,
          );
          if (event.data.text) nextWorkBlock = false;
        } else pending.reasoning = (pending.reasoning || "") + event.data.text;
        pending.notice = "";
        pending.activity = undefined;
        if (!this.frame) this.frame = requestAnimationFrame(this.flush);
        return;
      }
      if (event.event === "draft") {
        if (pending.workTimeline) {
          if (event.data.reset) {
            nextWorkBlock = true;
            pending.workTimeline = pending.workTimeline.flatMap<LiveWorkPart>(
              (part) =>
                part.kind !== "draft"
                  ? [part]
                  : event.data.keep && part.text.trim()
                    ? [{ kind: "commentary", text: part.text }]
                    : [],
            );
          } else {
            appendWorkText(
              pending.workTimeline,
              "draft",
              event.data.text,
              nextWorkBlock,
            );
            if (event.data.text) nextWorkBlock = false;
          }
        }
        pending.draft = event.data.reset
          ? ""
          : (pending.draft || "") + event.data.text;
        if (pending.draft) {
          pending.notice = "";
          pending.activity = undefined;
        }
        if (!this.frame) this.frame = requestAnimationFrame(this.flush);
        return;
      }
      if (event.event === "delta") {
        if (pending.draft && pending.workTimeline)
          pending.workTimeline = pending.workTimeline.filter(
            (part) => part.kind !== "draft",
          );
        pending.draft = "";
        pending.content += event.data.text;
        pending.notice = "";
        pending.activity = undefined;
        if (!this.frame) this.frame = requestAnimationFrame(this.flush);
        return;
      }
      if (event.event === "status") {
        if (event.data.workTimeline) {
          pending.workTimeline = [...event.data.workTimeline];
          nextWorkBlock = true;
        }
        pending.activity = undefined;
        pending.notice =
          event.data.status === "reading-image"
            ? t("正在阅读图片…")
            : t("正在阅读上下文…");
      }
      if (event.event === "fallback") {
        pending.activity = undefined;
        pending.fallback = event.data.message;
      }
      if (event.event === "activity") {
        pending.activity = event.data;
        pending.notice = event.data.message;
      }
      if (event.event === "error") {
        pending.tools = pending.tools?.map((t) =>
          t.status === "running" ? { ...t, status: "failed" } : t,
        );
        pending.error = event.data.error;
        pending.errorKind = event.data.kind;
        pending.activity = undefined;
        streamState.terminal = true;
        pending.phase = "incomplete";
        // A failed or cancelled attempt no longer serves its read passages.
        pending.readSources = undefined;
        pending.notice = this.io.latestRun
          ? t("回答中断，正在检查可继续的进度…")
          : t("{{error}}（回答未完成）", { error: event.data.error });
      }
      if (event.event === "done") {
        pending.activity = undefined;
        streamState.terminal = true;
        pending.phase = "syncing";
        pending.notice = t("回答已保存，正在同步…");
      }
      this.flush();
    };
    try {
      if (continuing && resumeRun && this.io.continueRun)
        await this.io.continueRun(resumeRun, controller.signal, emit, accepted);
      else if (resumeRun && this.io.resume)
        await this.io.resume(resumeRun, controller.signal, emit);
      else
        await this.io.stream(
          input.focusedDocumentId ?? "",
          input,
          controller.signal,
          emit,
          accepted,
        );
      if (!this.current(serial)) return;
      if (!streamState.terminal && !controller.signal.aborted) {
        pending.tools = pending.tools?.map((t) =>
          t.status === "running" ? { ...t, status: "failed" } : t,
        );
        pending.phase = "unconfirmed";
        pending.notice = t("正在确认回答状态…");
      }
    } catch (error) {
      if (!this.current(serial)) return;
      if (!streamState.terminal && !controller.signal.aborted) {
        pending.tools = pending.tools?.map((t) =>
          t.status === "running" ? { ...t, status: "failed" } : t,
        );
        pending.continuationRejected =
          continuing && error instanceof RequestError && error.status === 409;
        if (pending.continuationRejected) {
          pending.resumable = false;
          pending.readSources = undefined;
        }
        pending.phase = pending.continuationRejected
          ? "incomplete"
          : "unconfirmed";
        pending.error =
          error instanceof Error ? error.message : t("回答连接中断");
        pending.notice = pending.continuationRejected
          ? pending.error
          : t("{{error}}；正在确认回答状态…", { error: pending.error });
      }
    } finally {
      if (this.current(serial)) {
        clearApprovals(pending);
        if (replacing && !streamState.received) {
          pending.content = replacing.content;
          pending.draft = replacing.draft;
          pending.reasoning = replacing.reasoning;
          pending.workTimeline = replacing.workTimeline;
          if (!controller.signal.aborted)
            pending.readSources = replacing.readSources;
        }
        this.flush();
        await this.settle(serial, pending);
      }
    }
  }
  private async settle(serial: number, pending: PendingAnswer) {
    const cancellation = this.cancellation;
    if (cancellation?.pending === pending) {
      await cancellation.done;
      if (this.cancellation === cancellation) this.cancellation = undefined;
    }
    if (!this.current(serial)) return;
    // Read the final run after cancellation acknowledgement, not after SSE abort.
    await this.refreshRun(serial, pending);
    if (!this.current(serial)) return;
    // Keep the single-request lock until reconciliation ends; never re-POST automatically.
    await this.reconcile(serial, pending);
    if (this.current(serial)) this.publish({ busy: false });
  }
  cancel() {
    const pending = this.active;
    if (pending && this.regeneration === this.serial) {
      this.serial++;
      this.regeneration = undefined;
      this.query?.abort();
      stopPendingAnswer(pending);
      this.publish({ busy: false });
      return;
    }
    if (
      !pending ||
      (pending.phase !== "generating" &&
        !(this.io.cancel && pending.phase === "unconfirmed"))
    )
      return;
    const watching = pending.phase === "generating";
    const serial = watching ? this.serial : ++this.serial;
    stopPendingAnswer(pending);
    pending.controller.abort();
    if (this.io.cancel) {
      this.cancellation = {
        pending,
        done: this.io.cancel(pending.input, pending.run).then(
          () => {},
          (error: unknown) => {
            if (
              !this.current(serial) ||
              this.active !== pending ||
              pending.run?.status === "cancelled"
            )
              return;
            pending.phase = "unconfirmed";
            pending.error =
              error instanceof Error
                ? t("停止状态未确认：{{message}}", { message: error.message })
                : t("停止状态未确认。");
            pending.notice = pending.error;
            this.flush();
          },
        ),
      };
    }
    if (watching) this.flush();
    else {
      this.publish({ busy: true });
      void this.settle(serial, pending);
    }
  }
  retrySync = async () => {
    if (!this.alive || this.state.busy) return;
    if (!this.state.loaded) {
      await this.load();
      return;
    }
    if (!this.active) return;
    const serial = this.serial,
      pending = this.active;
    this.publish({ busy: true });
    await this.refreshRun(serial, pending);
    if (!this.current(serial)) return;
    await this.reconcile(serial, pending);
    if (this.current(serial)) this.publish({ busy: false });
  };
  regenerate = async (provider: string) => {
    const pending = this.active;
    if (
      !this.alive ||
      this.state.busy ||
      !this.state.loaded ||
      !provider ||
      !pending ||
      ["generating", "syncing", "saved", "cancelled"].includes(pending.phase)
    )
      return;
    const serial = ++this.serial;
    this.regeneration = serial;
    this.publish({ busy: true });
    // A disconnect can race a successful save. Never replay until history is
    // reachable, and let the server enforce the unanswered-tail boundary again.
    const synced = await this.reconcile(serial, pending);
    try {
      if (
        !this.current(serial) ||
        !synced ||
        pending.savedId ||
        pending.regenerationBlocked ||
        pending.phase === "cancelled"
      )
        return;
      const run = await this.io.latestRun?.(this.querySignal());
      if (!this.current(serial)) return;
      if (this.acceptsRun(run, pending) && run.status === "cancelled") {
        pending.run = mergeRun(pending.run, run);
        stopPendingAnswer(pending);
        return;
      }
      if (run?.status === "running" && (!this.acceptsRun(run, pending) || !this.io.resume))
        throw new Error(t("回答状态已更新，请重新加载对话。"));
      this.regeneration = undefined;
      if (run?.status === "running") {
        await this.generate(
          { ...pending.input, provider: run.provider },
          pending,
          run,
        );
      } else await this.generate({ ...pending.input, provider }, pending);
    } finally {
      if (this.regeneration === serial) {
        this.regeneration = undefined;
        if (this.current(serial)) this.publish({ busy: false });
      }
    }
  };
  private matchesQuestion(run: ChatRun, question: Message) {
    return (
      run.userMessageId === question.id &&
      run.documentId === question.documentId &&
      (!this.sessionId || run.sessionId === this.sessionId)
    );
  }
  private acceptsRun(
    run: ChatRun | undefined,
    pending: PendingAnswer,
  ): run is ChatRun {
    return (
      !!run &&
      run.documentId === (pending.input.focusedDocumentId ?? "") &&
      (!this.sessionId || run.sessionId === this.sessionId) &&
      run.userMessageId === pending.input.userMessageId
    );
  }
  private async refreshRun(serial: number, pending: PendingAnswer) {
    if (!this.io.latestRun || !this.current(serial)) return;
    try {
      const run = await this.io.latestRun(this.querySignal());
      if (!this.current(serial) || this.active !== pending) return;
      pending.runStatusUnconfirmed = false;
      if (this.acceptsRun(run, pending)) {
        // Checkpoint presence cannot override a definite rejection for this run.
        // A different run has its own eligibility; an explicit reload rebuilds state too.
        if (pending.run?.id !== run.id) pending.continuationRejected = false;
        pending.run = mergeRun(pending.run, run);
        if (run.status === "cancelled" || pending.phase === "cancelled") {
          stopPendingAnswer(pending);
          return;
        }
        pending.resumable =
          !pending.continuationRejected &&
          !!run.resumable &&
          !!this.io.continueRun;
        pending.reconnectable =
          run.status === "running" &&
          !!this.io.resume &&
          !pending.controller.signal.aborted;
      } else {
        pending.resumable = false;
        pending.reconnectable = false;
      }
    } catch {
      if (this.current(serial) && this.active === pending)
        pending.runStatusUnconfirmed = true;
    }
  }
  continueRun = () => this.resumePending(true);
  reconnect = () => this.resumePending(false);
  private async resumePending(continueFromCheckpoint: boolean) {
    const pending = this.active;
    if (
      !this.alive ||
      this.state.busy ||
      !this.state.loaded ||
      !pending ||
      pending.phase === "cancelled" ||
      !pending.run ||
      (!continueFromCheckpoint && !this.io.resume) ||
      (continueFromCheckpoint &&
        (!this.io.continueRun || pending.continuationRejected))
    )
      return;
    const originalRun = pending.run;
    const serial = ++this.serial;
    this.regeneration = serial;
    this.publish({ busy: true });
    try {
      if (
        !(await this.reconcile(serial, pending)) ||
        !this.current(serial) ||
        pending.savedId ||
        pending.regenerationBlocked
      )
        return;
      const run = await this.io.latestRun?.(this.querySignal());
      if (!this.current(serial)) return;
      if (!this.acceptsRun(run, pending) || run.id !== originalRun.id)
        throw new Error(t("回答状态已更新，请重新加载对话。"));
      if (run.status === "cancelled") {
        pending.run = mergeRun(pending.run, run);
        stopPendingAnswer(pending);
        return;
      }
      if (run.status === "running" && this.io.resume) {
        this.regeneration = undefined;
        await this.generate(
          { ...pending.input, provider: run.provider },
          pending,
          run,
        );
      } else if (
        continueFromCheckpoint &&
        run.resumable &&
        this.io.continueRun
      ) {
        this.regeneration = undefined;
        await this.generate(
          { ...pending.input, provider: run.provider },
          pending,
          run,
          true,
        );
      } else {
        pending.resumable = false;
        pending.reconnectable = false;
        throw new Error(t("当前回答无法继续，请重新加载对话。"));
      }
    } catch (error) {
      if (this.current(serial)) {
        pending.notice =
          error instanceof Error
            ? error.message
            : t("当前回答无法继续，请重新加载对话。");
        this.flush();
      }
    } finally {
      if (this.regeneration === serial) this.regeneration = undefined;
      if (this.current(serial)) this.publish({ busy: false });
    }
  }
  private async reconcile(serial: number, pending: PendingAnswer) {
    try {
      const history = await this.io.messages(this.querySignal());
      if (!this.current(serial) || this.active !== pending) return false;
      let messages = this.checkedHistory(history);
      const userIndex = messages.findIndex(
        (message) =>
          message.id === pending.input.userMessageId && message.role === "user",
      );
      const turn = userIndex < 0 ? [] : messages.slice(userIndex + 1);
      const nextUser = turn.findIndex((message) => message.role === "user");
      const assistants = (nextUser < 0 ? turn : turn.slice(0, nextUser)).filter(
        (message) => message.role === "assistant",
      );
      const user = messages[userIndex],
        assistant = assistants[0];
      const sameUser =
        !!user &&
        user.documentId === (pending.input.focusedDocumentId ?? "") &&
        user.content === pending.input.prompt &&
        user.skill === pending.input.skill;
      const associated =
        sameUser &&
        assistant !== undefined &&
        assistants.length === 1 &&
        assistant.documentId === user.documentId;
      pending.regenerationBlocked =
        userIndex >= 0 &&
        !associated &&
        (userIndex !== messages.length - 1 || !sameUser);
      const messageKeys = { ...this.state.messageKeys };
      if (sameUser) {
        messageKeys[user.id] = `${pending.key}-user`;
        const webSearch = user.webSearch ?? false;
        // Once persisted, regenerate with the server's stable file IDs rather
        // than retaining and re-uploading local file bodies in the controller.
        const attachments = user.attachments && pending.input.attachments.some((item) => item.file)
          ? user.attachments
          : pending.input.attachments;
        if (pending.input.webSearch !== webSearch || pending.input.attachments !== attachments)
          pending.input = { ...pending.input, webSearch, attachments };
        if (
          this.acceptsRun(user.chatRun, pending) &&
          (!pending.run || pending.run.id === user.chatRun.id)
        )
          pending.run = mergeRun(pending.run, user.chatRun);
        if (pending.run?.status === "cancelled") stopPendingAnswer(pending);
        if (pending.run && pending.run !== user.chatRun) {
          messages = messages.slice();
          messages[userIndex] = { ...user, chatRun: pending.run };
        }
      }
      if (associated) {
        messageKeys[assistant.id] = pending.key;
        pending.savedId = assistant.id;
        pending.content = assistant.content;
        pending.reasoning = assistant.reasoning;
        pending.tools = assistant.tools;
        pending.workTimeline = assistant.workTimeline;
        pending.draft = "";
        pending.phase = "saved";
        pending.notice = "";
      } else if (pending.phase === "cancelled") {
        pending.notice = "";
      } else {
        // Keep the failure cause visible next to the continue affordance.
        const reason = pending.error || pending.run?.error;
        pending.notice = pending.regenerationBlocked
          ? t("这轮问题已有后续记录，无法重新生成。")
          : pending.continuationRejected
            ? pending.error || t("回答已中断，请重新生成。")
            : pending.phase === "syncing"
              ? t("回答已保存，暂未读取到对应记录，请重试。")
              : pending.runStatusUnconfirmed
                ? t("暂时无法确认回答状态，请恢复连接后重试。")
                : pending.reconnectable
                  ? t("连接暂时断开，回答还在生成中，点击重连即可继续查看。")
                  : pending.resumable
                    ? reason
                      ? t("{{reason}}。回答已暂停，可从已保存的进度继续。", {
                          reason,
                        })
                      : t("回答已暂停，可从已保存的进度继续。")
                    : pending.error
                      ? t("{{error}}（回答未完成，可重新生成）", {
                          error: pending.error,
                        })
                      : t("回答未完成，可重新生成。");
      }
      this.publish({ messages, messageKeys });
      return true;
    } catch {
      if (!this.current(serial)) return false;
      if (pending.phase !== "cancelled")
        pending.notice = pending.continuationRejected
          ? pending.error || t("回答已中断，请重新生成。")
          : pending.phase === "syncing"
            ? t("回答已保存，暂时无法读取，请稍后重试。")
            : t("暂时无法读取对话记录，请稍后重试。");
      this.publish({ pending: { ...pending } });
      return false;
    }
  }
}

export function chatRetryAction(
  state: ChatSnapshot,
): "reload" | "sync" | "regenerate" | "continue" | "reconnect" | undefined {
  if (state.loadError) return "reload";
  const pending = state.pending;
  if (
    !pending ||
    pending.regenerationBlocked ||
    ["generating", "saved", "cancelled"].includes(pending.phase)
  )
    return;
  if (pending.continuationRejected) return "regenerate";
  if (pending.runStatusUnconfirmed) return "sync";
  if (pending.reconnectable) return "reconnect";
  if (pending.resumable) return "continue";
  return pending.phase === "syncing" ? "sync" : "regenerate";
}
