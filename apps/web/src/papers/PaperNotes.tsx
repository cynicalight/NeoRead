import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Annotation, Document } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import { documentOrder, validHighlightColor } from "../annotations";
import { useAnnotationUpdates } from "../useAnnotationUpdates";
import { readPaperNote } from "../paper-note-state";

const PAGE = 20;
/** The kinds counted by `noteCount` and `highlightCount`. */
const listed: Partial<Record<Annotation["kind"], true>> = {
  highlight: true,
  underline: true,
  note: true,
};

/** The paper's note and annotations, collapsed until the reader opens it. */
export function PaperNotes({ doc }: { doc: Document }) {
  return (
    <Collapsible className="paper-notes">
      <CollapsibleTrigger
        render={
          <Button variant="ghost" size="xs" className="paper-notes-trigger" />
        }
      >
        <span>笔记</span>
        <ChevronRight className="paper-notes-chevron" />
      </CollapsibleTrigger>
      {/* The panel unmounts while closed, so nothing loads until it opens. */}
      <CollapsibleContent>
        <PaperNotesList doc={doc} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function PaperNotesList({ doc }: { doc: Document }) {
  const [items, setItems] = useState<Annotation[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  useAnnotationUpdates(
    doc.id,
    (all) => setItems(all.filter((a) => listed[a.kind]).sort(documentOrder)),
    () => setItems(null),
  );
  useEffect(() => {
    let active = true;
    void readPaperNote(doc.id)
      .then((body) => {
        if (active) setNote(body.trim());
      })
      .catch(() => {
        if (active) setNote("");
      });
    return () => {
      active = false;
    };
  }, [doc.id]);
  if (!items || note === null)
    return <p className="paper-notes-empty">加载中…</p>;
  if (!items.length && !note)
    return <p className="paper-notes-empty">还没有笔记或标注</p>;
  const longNote = note.length > 300 || note.split("\n").length > 6;
  return (
    <div className="paper-notes-list">
      {note && (
        <div className="paper-notes-document">
          <p data-open={noteOpen}>{note}</p>
          {longNote && (
            <Button
              size="xs"
              variant="link"
              className="px-0"
              onClick={() => setNoteOpen(!noteOpen)}
            >
              {noteOpen ? "收起" : "展开全文"}
            </Button>
          )}
        </div>
      )}
      {items.slice(0, shown).map((a) => (
        <article
          key={a.id}
          className="paper-note-item"
          style={{
            borderColor: validHighlightColor(a.color) ? a.color : undefined,
          }}
        >
          {a.quote && <blockquote>{a.quote}</blockquote>}
          {a.note && <p>{a.note}</p>}
          {a.location.type === "pdf" && (
            <span className="paper-note-page">第 {a.location.page} 页</span>
          )}
        </article>
      ))}
      {items.length > shown && (
        <Button
          size="xs"
          variant="ghost"
          className="w-full"
          onClick={() => setShown(shown + PAGE)}
        >
          显示更多（剩余 {items.length - shown}）
        </Button>
      )}
    </div>
  );
}
