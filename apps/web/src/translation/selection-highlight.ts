import { markFormulas } from "./formula-highlight";
// Keep the browser's selection for dragging, keyboard selection and copying.
// A custom highlight paints text-sized backgrounds without selection line fill.
export function installTranslationSelectionHighlight(host: HTMLElement) {
  const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
  if (!registry || typeof Highlight === "undefined") return;
  const document = host.ownerDocument;
  const name = "neoread-translation-selection";
  let highlight: Highlight | undefined;
  let active = false;
  let observing = false;
  const observer = new MutationObserver(() => update());
  const startObserving = () => {
    if (observing) return;
    observing = true;
    observer.observe(host, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  };
  const stopObserving = () => {
    if (!observing) return;
    observing = false;
    observer.disconnect();
  };
  const clear = () => {
    stopObserving();
    if (!active && !highlight) return;
    if (highlight && registry.get(name) === highlight) registry.delete(name);
    highlight = undefined;
    active = false;
    markFormulas(host, name, []);
    host.removeAttribute("data-compact-selection");
  };
  const update = () => {
    const selection = document.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    // Settle cheap checks before serializing the selection, which lays out what it spans.
    if (
      !range ||
      selection?.isCollapsed ||
      !host.contains(range.startContainer) ||
      !host.contains(range.endContainer) ||
      !selection?.toString().trim()
    ) {
      clear();
      return;
    }
    highlight = new Highlight(range.cloneRange());
    // Active selection remains visible over saved annotation backgrounds.
    highlight.priority = 1;
    registry.set(name, highlight);
    active = true;
    // A selection touching a formula selects it whole.
    markFormulas(host, name, [range]);
    host.setAttribute("data-compact-selection", "");
    startObserving();
  };
  document.addEventListener("selectionchange", update);
  update();
  return () => {
    document.removeEventListener("selectionchange", update);
    clear();
  };
}
