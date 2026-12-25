import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { Check } from "lucide-react";
import type { Document } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@neoread/ui/components/popover";
import { LibraryIcon } from "../LibraryModeSwitcher";
import { SearchInput } from "../SearchInput";
import { t } from "../i18n";
import { matchingDocuments } from "./chat-draft";

export function ChatDocumentPicker({
  documents, title, trigger, value, onPick, children,
}: {
  documents: Document[];
  title: string;
  trigger: ReactElement;
  value?: string;
  onPick: (id: string) => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const matches = open ? matchingDocuments(documents, query) : [];
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent side="top" align="start" initialFocus={search} className="w-72 max-w-[calc(100vw-2rem)]">
        <PopoverTitle>{title}</PopoverTitle>
        {children}
        <SearchInput
          ref={search}
          icon
          aria-label={t("搜索文档")}
          placeholder={t("搜索标题、作者或标签")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery("")}
        />
        {matches.length ? (
          <div className="grid max-h-52 gap-0.5 overflow-y-auto [scrollbar-width:none]" role="group" aria-label={t("可选文档")}>
            {matches.map((document) => {
              const selected = value === document.id;
              return (
                <Button
                  key={document.id}
                  type="button"
                  variant="ghost"
                  className="h-auto min-h-8 min-w-0 justify-start px-2 py-1 text-left font-normal"
                  aria-pressed={selected}
                  onClick={() => {
                    onPick(document.id);
                    changeOpen(false);
                  }}
                >
                  <LibraryIcon library={document.library} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{document.title}</span>
                    {document.author && <span className="block truncate text-xs text-muted-foreground">{document.author}</span>}
                  </span>
                  {selected && <Check className="text-picked!" />}
                </Button>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground" role="status">
            {query.trim() ? t("没有匹配的文档") : t("当前资料库中没有文档")}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
