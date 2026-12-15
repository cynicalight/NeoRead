import { useEffect, useRef, useState } from "react";
import { Button } from "@neoread/ui/components/button";
import "../chat/markdown.css";
import type { LivePreviewProbe } from "./live-preview";
import { createNoteEditor } from "./note-editor";
import { largeNote, sampleNote } from "./note-samples";

type Probe = LivePreviewProbe & {
  loadMs: number;
  doc: () => string;
  /** Builds between compositionstart and compositionend DOM events. */
  buildsInCompositionWindow: number;
};

declare global {
  interface Window {
    __noteEditor?: Probe;
  }
}

/** Development-only page for the CodeMirror live-preview prototype. */
export default function NoteEditorPreview() {
  const host = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(sampleNote);
  const [dark, setDark] = useState(false);
  const [stats, setStats] = useState("");
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => {
    const mount = document.createElement("div");
    host.current?.append(mount);
    const probe: Probe = {
      builds: 0,
      buildsWhileComposing: 0,
      lastBuildMs: 0,
      frozenUpdates: 0,
      loadMs: 0,
      doc: () => "",
      buildsInCompositionWindow: 0,
    };
    const started = performance.now();
    const editor = createNoteEditor(mount, text, () => {}, {
      ariaLabel: "笔记",
      probe,
    });
    probe.loadMs = performance.now() - started;
    probe.doc = () => editor.view.state.doc.toString();
    window.__noteEditor = probe;
    let windowStart = 0;
    const note = (event: CompositionEvent) => {
      if (event.type === "compositionstart") windowStart = probe.builds;
      if (event.type === "compositionend")
        probe.buildsInCompositionWindow += probe.builds - windowStart;
      setLog((lines) =>
        [
          `${event.type} ${event.data} composing=${editor.view.composing}`,
          ...lines,
        ].slice(0, 12),
      );
    };
    const content = editor.view.contentDOM;
    content.addEventListener("compositionstart", note);
    content.addEventListener("compositionupdate", note);
    content.addEventListener("compositionend", note);
    const timer = setInterval(
      () =>
        setStats(
          `${editor.view.state.doc.length} 字符 · 加载 ${probe.loadMs.toFixed(1)} ms · ` +
            `装饰重建 ${probe.builds} 次（最近 ${probe.lastBuildMs.toFixed(2)} ms）· ` +
            `组合输入中冻结 ${probe.frozenUpdates} 次 · 组合中重建 ${probe.buildsWhileComposing} 次`,
        ),
      250,
    );
    return () => {
      content.removeEventListener("compositionstart", note);
      content.removeEventListener("compositionupdate", note);
      content.removeEventListener("compositionend", note);
      clearInterval(timer);
      void editor.destroy();
      mount.remove();
      delete window.__noteEditor;
    };
  }, [text]);
  return (
    <main className="mx-auto flex h-dvh max-w-3xl flex-col gap-3 bg-background p-6 text-foreground">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setText(sampleNote)}>
          示例笔记
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setText(largeNote())}
        >
          10 万字笔记
        </Button>
        <Button variant="outline" size="sm" onClick={() => setDark(!dark)}>
          {dark ? "浅色" : "深色"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="stats">
        {stats}
      </p>
      <div
        ref={host}
        className="paper-note-rich message-markdown paper-note-markdown"
      />
      <pre className="h-40 overflow-auto text-xs text-muted-foreground">
        {log.join("\n")}
      </pre>
    </main>
  );
}
