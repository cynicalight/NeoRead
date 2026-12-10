import { useEffect, useLayoutEffect } from "react";
import { createStore, useStore } from "zustand";
import { api } from "@neoread/api";
import type {
  ChatMention,
  LibraryChatRequest,
  LibraryChatScope,
  LibraryChatSession,
} from "@neoread/core";
import { useLibraryComposers, usePaperUI } from "../papers/state";
import {
  LibraryChatDrafts,
  localLibraryDraft,
  sameLibraryScope,
} from "./library-chat-drafts";
import { libraryChatSession } from "./library-chat-session";

type Turn = Pick<
  LibraryChatRequest,
  "mentions" | "webSearch" | "skill" | "effort"
> & {
  question: string;
  provider: string;
};

export class LibraryChats {
  private sidebarScope: LibraryChatScope = { mode: "all" };
  private draftScopePinned = false;
  private draft: LibraryChatSession | undefined = localLibraryDraft(
    this.sidebarScope,
  );
  private catalog: LibraryChatSession[] = [];
  private composerKeys = new Map<string, string>();
  private drafts = new LibraryChatDrafts();
  private listing?: AbortController;
  private version = 0;
  private scopeWrites = new Set<string>();
  private visible = false;
  private poll?: ReturnType<typeof setTimeout>;
  private selection = 0;

  readonly store = createStore(() => ({
    current: this.draft!,
    sessions: [this.draft!],
    session: libraryChatSession(this.draft!.id, true),
    composerKey: this.draft!.id,
    isDraft: true,
    creating: false,
    updatingScope: false,
    error: "",
  }));

  private publishCatalog(currentId = this.store.getState().current.id) {
    const sessions = this.draft ? [this.draft, ...this.catalog] : this.catalog;
    const current = sessions.find((s) => s.id === currentId);
    if (current) this.store.setState({ sessions, current });
  }

  private upsert(session: LibraryChatSession) {
    ++this.version;
    this.catalog = [
      session,
      ...this.catalog.filter((s) => s.id !== session.id),
    ];
    this.publishCatalog();
  }

  setSidebarScope(scope: LibraryChatScope) {
    if (
      sameLibraryScope(this.sidebarScope, scope) &&
      this.sidebarScope.label === scope.label
    )
      return;
    this.sidebarScope = scope;
    if (this.draft && !this.draftScopePinned) {
      this.draft = { ...this.draft, scope };
      this.publishCatalog();
    }
  }

  refresh = async (): Promise<void> => {
    clearTimeout(this.poll);
    this.listing?.abort();
    const listing = new AbortController();
    this.listing = listing;
    const revision = this.version;
    try {
      const signal = AbortSignal.any([
        listing.signal,
        AbortSignal.timeout(15_000),
      ]);
      let sessions = await api.libraryChatSessions(signal);
      if (listing.signal.aborted) return;
      if (await this.drafts.reconcile(sessions))
        sessions = await api.libraryChatSessions(signal);
      if (listing.signal.aborted) return;
      if (revision !== this.version) return this.refresh();
      this.catalog = sessions;
      const { current, isDraft } = this.store.getState();
      if (!isDraft && !sessions.some((s) => s.id === current.id))
        this.newDraft();
      this.publishCatalog();
      this.store.setState({ error: "" });
    } catch (error) {
      if (!listing.signal.aborted)
        this.store.setState({ error: (error as Error).message });
    } finally {
      if (
        !listing.signal.aborted &&
        this.visible &&
        this.catalog.some((s) => s.latestRun?.status === "running")
      ) {
        clearTimeout(this.poll);
        this.poll = setTimeout(this.refresh, 3000);
      }
    }
  };

  private cancelCreation() {
    ++this.selection;
    this.drafts.cancel();
    this.store.setState({ creating: false });
  }

  private activate(current: LibraryChatSession, empty = false) {
    this.cancelCreation();
    this.store.getState().session.dispose();
    const isDraft = this.draft?.id === current.id;
    const session = libraryChatSession(current.id, isDraft || empty, () => {
      void this.refresh();
    });
    this.store.setState({
      current,
      isDraft,
      session,
      updatingScope: this.scopeWrites.has(current.id),
      composerKey: this.composerKeys.get(current.id) ?? current.id,
    });
    this.publishCatalog();
    if (!empty && !isDraft) void session.load();
  }

  select = (id: string) => {
    const state = this.store.getState();
    if (id === state.current.id) return;
    const current = state.sessions.find((s) => s.id === id);
    if (current) this.activate(current);
  };

  newDraft = () => {
    this.draftScopePinned = false;
    this.draft ??= localLibraryDraft(this.sidebarScope);
    if (
      !sameLibraryScope(this.draft.scope, this.sidebarScope) ||
      this.draft.scope.label !== this.sidebarScope.label
    ) {
      this.draft = { ...this.draft, scope: this.sidebarScope };
    }
    if (this.store.getState().current.id === this.draft.id) {
      this.cancelCreation();
      this.publishCatalog();
    } else this.activate(this.draft);
  };

  launchDraft = (options: {
    scope: LibraryChatScope;
    prompt?: string;
    mentions?: ChatMention[];
    skill?: string;
    autoSend?: {
      provider: string;
      webSearch?: boolean;
      effort?: LibraryChatRequest["effort"];
    };
  }) => {
    const scope = options.scope;
    const mentionedPapers = (options.mentions ?? []).flatMap((mention) =>
      mention.kind === "document" && mention.id ? [mention.id] : [],
    );
    const draft = localLibraryDraft(
      scope.mode === "custom" && mentionedPapers.length
        ? { ...scope, documentIds: [...new Set([...(scope.documentIds ?? []), ...mentionedPapers])] }
        : scope,
    );
    this.draft = draft;
    this.draftScopePinned = true;
    this.activate(draft);
    const { editComposer, clearComposer } = useLibraryComposers.getState();
    editComposer(draft.id, {
      prompt: options.prompt ?? "",
      mentions: options.mentions ?? [],
      skill: options.skill,
    });
    usePaperUI.getState().setAgentOpen(true);
    if (options.autoSend && options.prompt?.trim()) {
      const question = options.prompt.trim();
      return this.send(
        {
          question,
          mentions: options.mentions ?? [],
          provider: options.autoSend.provider,
          webSearch: options.autoSend.webSearch,
          skill: options.skill,
          effort: options.autoSend.effort,
        },
        () => clearComposer(draft.id),
      );
    }
    return Promise.resolve();
  };

  private async promote(title?: string) {
    const draft = this.draft;
    if (!draft || this.store.getState().creating) return;
    const selection = this.selection;
    this.store.setState({ creating: true });
    try {
      const saved = await this.drafts.create(draft.scope, title);
      if (selection !== this.selection) return;
      this.composerKeys.set(saved.id, draft.id);
      this.draft = undefined;
      this.upsert(saved);
      this.activate(saved, true);
      return saved;
    } catch (error) {
      if (selection === this.selection) throw error;
    } finally {
      if (selection === this.selection)
        this.store.setState({ creating: false });
    }
  }

  rename = async (id: string, title: string) => {
    if (id === this.draft?.id) {
      if (id === this.store.getState().current.id) await this.promote(title);
    } else {
      const updated = await api.updateLibraryChatSession(id, { title });
      const current = this.catalog.find((s) => s.id === id);
      if (current)
        this.upsert({
          ...current,
          title: updated.title,
          updatedAt: updated.updatedAt,
        });
    }
  };

  remove = async (id: string) => {
    if (id !== this.draft?.id) {
      await api.deleteLibraryChatSession(id);
      this.catalog = this.catalog.filter((s) => s.id !== id);
      this.composerKeys.delete(id);
      ++this.version;
    } else this.draft = undefined;
    if (id === this.store.getState().current.id) {
      if (this.catalog.length) this.activate(this.catalog[0]);
      else this.newDraft();
    } else this.publishCatalog();
  };

  fork = async (
    upToMessageId?: string,
    options?: { excludeMessage?: boolean; title?: string },
  ) => {
    const { current, isDraft } = this.store.getState();
    if (isDraft) return undefined;
    const forked = await api.forkLibraryChatSession(current.id, {
      upToMessageId,
      excludeMessage: options?.excludeMessage,
      title: options?.title,
    });
    this.upsert(forked);
    this.activate(forked);
    await this.store.getState().session.load();
    return forked;
  };

  compact = async () => {
    const { current, isDraft } = this.store.getState();
    if (isDraft) return undefined;
    return api.compactLibraryChatSession(current.id);
  };

  updateScope = async (scope: LibraryChatScope) => {
    const { current, isDraft, creating } = this.store.getState();
    if (creating || this.scopeWrites.has(current.id)) return;
    if (isDraft) {
      this.draftScopePinned = !sameLibraryScope(scope, this.sidebarScope);
      this.draft = { ...current, scope };
      this.publishCatalog();
      return;
    }
    this.scopeWrites.add(current.id);
    this.store.setState({ updatingScope: true });
    try {
      const updated = await api.updateLibraryChatSession(current.id, { scope });
      const existing = this.catalog.find((s) => s.id === current.id);
      if (existing)
        this.upsert({
          ...existing,
          scope: updated.scope,
          updatedAt: updated.updatedAt,
        });
    } catch (error) {
      await this.refresh();
      throw error;
    } finally {
      this.scopeWrites.delete(current.id);
      if (this.store.getState().current.id === current.id)
        this.store.setState({ updatingScope: false });
    }
  };

  send = async (input: Turn, onAccepted?: () => void) => {
    const initial = this.store.getState();
    if (!input.question.trim() || initial.creating || initial.updatingScope)
      return;
    const target = initial.isDraft ? await this.promote() : initial.current;
    const { session, current } = this.store.getState();
    if (target?.id !== current.id) return;
    if (session.getSnapshot().busy || !session.getSnapshot().loaded) return;
    const sending = session.send({
      prompt: input.question,
      provider: input.provider,
      effort: input.effort,
      webSearch: input.webSearch,
      skill: input.skill,
      mentions: input.mentions,
      attachments: [],
      references: [],
      context: "",
    });
    onAccepted?.();
    await sending;
    await this.refresh();
  };

  stop = () => {
    if (this.store.getState().creating) this.cancelCreation();
    else this.store.getState().session.cancel();
  };

  mount = () => {
    this.visible = true;
    void this.refresh();
    const { session, isDraft } = this.store.getState();
    if (!isDraft) void session.load();
    return () => {
      this.visible = false;
      clearTimeout(this.poll);
      this.listing?.abort();
      this.cancelCreation();
    };
  };
}

// Keep the active session and unsent draft while visiting a cited paper.
let library: LibraryChats | undefined;
export function getLibraryChats() {
  return (library ??= new LibraryChats());
}
export function launchLibraryAgent(
  options: Parameters<LibraryChats["launchDraft"]>[0],
) {
  return getLibraryChats().launchDraft(options);
}
export function useLibraryChat(scope: LibraryChatScope) {
  const chats = getLibraryChats();
  const state = useStore(chats.store);
  useLayoutEffect(() => chats.setSidebarScope(scope), [chats, scope]);
  useEffect(chats.mount, [chats]);
  return {
    ...state,
    refresh: chats.refresh,
    select: chats.select,
    newDraft: chats.newDraft,
    rename: chats.rename,
    remove: chats.remove,
    fork: chats.fork,
    compact: chats.compact,
    updateScope: chats.updateScope,
    send: chats.send,
    stop: chats.stop,
  };
}
