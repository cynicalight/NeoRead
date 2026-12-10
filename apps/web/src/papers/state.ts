import { create } from "zustand";
import type { ChatMention, LibraryMode, SmartCategory, TagBoard } from "@neoread/core";
import type { BookView, PaperView } from "./model";

type LibraryComposer = {
  prompt: string;
  mentions: ChatMention[];
  skill?: string;
};

export const emptyLibraryComposer: LibraryComposer = {
  prompt: "",
  mentions: [],
};

export const useLibraryComposers = create<{
  composers: Record<string, LibraryComposer>;
  editComposer: (key: string, patch: Partial<LibraryComposer>) => void;
  clearComposer: (key: string) => void;
}>((set) => ({
  composers: {},
  editComposer: (key, patch) =>
    set(({ composers }) => ({
      composers: {
        ...composers,
        [key]: { ...(composers[key] ?? emptyLibraryComposer), ...patch },
      },
    })),
  clearComposer: (key) =>
    set(({ composers }) => {
      const next = { ...composers };
      delete next[key];
      return { composers: next };
    }),
}));

/** Session state shared by the paper sidebar, list and detail panel. */
export const usePaperUI = create<{
  agentOpen: boolean;
  setAgentOpen: (open: boolean) => void;
  view: PaperView;
  query: string;
  tagFilter: Pick<TagBoard, "tags" | "match">;
  setTagFilter: (filter: Pick<TagBoard, "tags" | "match">) => void;
  selectedId: string | null;
  picking: boolean;
  picked: Set<string>;
  anchor: string | null;
  /** Papers to place in a category being named, or null when closed. */
  naming: string[] | null;
  /** Parent of the category being named, "" for a top-level one. */
  namingParent: string;
  setNaming: (ids: string[] | null, parent?: string) => void;
  /** The smart category being created or edited, or null when closed. */
  smartEditing: SmartCategory | null;
  setSmartEditing: (smart: SmartCategory | null) => void;
  /** Papers in the citation export dialog, or null when closed. */
  exporting: { ids: string[]; title: string } | null;
  setExporting: (exporting: { ids: string[]; title: string } | null) => void;
  setView: (view: PaperView) => void;
  setQuery: (query: string) => void;
  select: (id: string | null) => void;
  startPicking: (ids?: string[]) => void;
  stopPicking: () => void;
  /** Toggle one paper, or add the range from the last anchor with shift. */
  togglePick: (id: string, range: boolean, visible: string[]) => void;
  setPicked: (ids: Iterable<string>) => void;
}>((set) => ({
  agentOpen: false,
  setAgentOpen: (agentOpen) => set({ agentOpen }),
  view: "all",
  query: "",
  tagFilter: { tags: [], match: "all" },
  setTagFilter: (tagFilter) => set({ tagFilter, selectedId: null }),
  selectedId: null,
  picking: false,
  picked: new Set(),
  anchor: null,
  naming: null,
  namingParent: "",
  setNaming: (naming, namingParent = "") => set({ naming, namingParent }),
  smartEditing: null,
  setSmartEditing: (smartEditing) => set({ smartEditing }),
  exporting: null,
  setExporting: (exporting) => set({ exporting }),
  setView: (view) => set({ view }),
  setQuery: (query) => set({ query }),
  select: (selectedId) => set({ selectedId }),
  startPicking: (ids = []) =>
    set({ picking: true, picked: new Set(ids), selectedId: null }),
  stopPicking: () => set({ picking: false, picked: new Set(), anchor: null }),
  togglePick: (id, range, visible) =>
    set((state) => {
      const picked = new Set(state.picked);
      const from = state.anchor ? visible.indexOf(state.anchor) : -1;
      const to = visible.indexOf(id);
      if (range && from >= 0 && to >= 0)
        for (const item of visible.slice(
          Math.min(from, to),
          Math.max(from, to) + 1,
        ))
          picked.add(item);
      else if (picked.has(id)) picked.delete(id);
      else picked.add(id);
      return { picked, anchor: id, picking: true };
    }),
  setPicked: (ids) => set({ picked: new Set(ids) }),
}));

/** Session state shared by the book sidebar, shelf and detail panel. */
export const useBookUI = create<{
  view: BookView;
  setView: (view: BookView) => void;
  /** The book shown in the detail panel. */
  selectedId: string | null;
  select: (id: string | null) => void;
  /** Books to place in a category being named, or null when closed. */
  naming: string[] | null;
  /** Parent of the category being named, "" for a top-level one. */
  namingParent: string;
  setNaming: (ids: string[] | null, parent?: string) => void;
}>((set) => ({
  view: "all",
  setView: (view) => set({ view }),
  selectedId: null,
  select: (selectedId) => set({ selectedId }),
  naming: null,
  namingParent: "",
  setNaming: (naming, namingParent = "") => set({ naming, namingParent }),
}));

/** The sidebar state of a library. */
export const libraryUI = (library: LibraryMode) =>
  library === "papers" ? usePaperUI : useBookUI;
