import { createContext, use, useCallback, useRef, useState } from "react";
import { panelMemory, usePanelState, useScrollMemory } from "./panel-memory";
import type { Document, LibraryMode } from "@neoread/core";
import { initialFilters, type LibraryFilters } from "./library";
import { useBookUI, usePaperUI } from "./papers/state";
import { useAttachments } from "./papers/attachments";
import { useReaderStore } from "./store";

interface PanelState {
  board?: {
    activeId: string | null;
    tags: string[];
    match: "all" | "any";
    view: "grid" | "list";
  };
  graph?: {
    filters: Record<"author" | "venue" | "manual", boolean>;
    query: string;
    hub: string | null;
    exploring: boolean;
    inspectorTop: number;
    resultsTop: number;
    view: { x: number; y: number; scale: number; fit: number };
  };
}

interface Visit {
  from: string;
  to: string;
  restore: () => void;
  panel: PanelState;
}

export const RelatedNavigationContext = createContext<{
  visit: (from: Document, to: Document) => void;
  back?: () => void;
  returning?: Visit;
  depth: number;
  graphKey: number;
  registerPanel: (capture: () => PanelState) => () => void;
} | null>(null);

const expandedDetails = panelMemory<boolean>();

export function useDetailScroll(id: string) {
  const navigation = use(RelatedNavigationContext);
  const key = `detail:${id}:${navigation?.depth ?? 0}`;
  const [expanded, setExpanded] = usePanelState(expandedDetails, key, false);
  const ref = useScrollMemory<HTMLElement>(key);
  return { ref, expanded, setExpanded };
}

// Navigate through the real library panels so menus, attachments and keyboard
// shortcuts all operate on the displayed document. Never change the startup mode.
export function useRelatedNavigation(
  mode: LibraryMode,
  filters: LibraryFilters,
  setFilters: (v: LibraryFilters) => void,
  query: string,
  setQuery: (v: string) => void,
  setEditing: (v: boolean) => void,
) {
  const panel = useRef<() => PanelState>(null);
  const registerPanel = useCallback((capture: () => PanelState) => {
    panel.current = capture;
    return () => {
      panel.current = null;
    };
  }, []);
  const [path, setPath] = useState<Visit[]>([]);
  // Ordinary selection clears history but must keep the live graph mounted.
  const [graphKey, setGraphKey] = useState(0);
  const [returning, setReturning] = useState<Visit>();
  const book = useBookUI((s) => s.selectedId);
  const paper = usePaperUI((s) => s.selectedId);
  const attachment = useAttachments((s) => s.selected);
  const selected = mode === "books" ? book : paper;
  const current = path.at(-1);
  if (current && (current.to !== selected || (mode === "papers" && attachment)))
    setPath([]);
  if (returning && returning.from !== selected) setReturning(undefined);

  function show(target: Document) {
    if (target.library === "papers") setGraphKey((key) => key + 1);
    const state = useReaderStore.getState();
    if (mode !== target.library)
      state.setLibraryPreferences({
        ...state.libraryPreferences,
        mode: target.library,
      });
    if (target.library === "books") {
      setEditing(false);
      useBookUI.getState().select(target.id);
    } else {
      useAttachments.setState({ selected: null });
      usePaperUI.getState().stopPicking();
      usePaperUI.getState().select(target.id);
    }
  }
  function visit(from: Document, to: Document) {
    const books = useBookUI.getState();
    const { view, query: search, tagFilter } = usePaperUI.getState();
    const restore = () => {
      if (from.library === "books") {
        books.setView(books.view);
        setFilters(filters);
        setQuery(query);
      } else usePaperUI.setState({ view, query: search, tagFilter });
    };
    setPath([
      ...path,
      { from: from.id, to: to.id, restore, panel: panel.current?.() ?? {} },
    ]);
    setReturning(undefined);
    if (to.library === "books") {
      books.setView("all");
      setFilters(initialFilters);
      setQuery("");
    } else
      usePaperUI.setState({
        view: "all",
        query: "",
        tagFilter: { tags: [], match: "all" },
      });
    show(to);
  }
  function back() {
    const documents = useReaderStore.getState().documents;
    for (let i = path.length - 1; i >= 0; i--) {
      const frame = path[i];
      if (!frame) continue;
      const target = documents.find((d) => d.id === frame.from);
      if (!target) continue;
      frame.restore();
      setPath(path.slice(0, i));
      setReturning(frame);
      show(target);
      return;
    }
    setPath([]);
  }
  return {
    visit,
    back: current?.to === selected ? back : undefined,
    depth: path.length,
    graphKey,
    registerPanel,
    returning,
  };
}
