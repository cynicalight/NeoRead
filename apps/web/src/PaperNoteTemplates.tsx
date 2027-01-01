import { FilePlus2, Files } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@neoread/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { t } from "./i18n";
import { useNoteTemplates } from "./note-templates";
import { insertPaperNoteTemplate } from "./paper-note-insert";
import { getPaperNote } from "./paper-note-state";

export function PaperNoteTemplates({
  documentId,
  disabled,
  canCreate,
}: {
  documentId: string;
  disabled: boolean;
  canCreate: boolean;
}) {
  const { value, status } = useNoteTemplates();
  if (!value?.templates.length) return null;
  const initial =
    canCreate &&
    value.templates.find((item) => item.name === value.defaultName);
  const insert = (markdown: string, create = false) => {
    const { body } = getPaperNote(documentId).getSnapshot();
    if ([...body].length + [...markdown].length > 100000) {
      toast.error(t("插入后笔记将超过 100000 个字符。"));
      return;
    }
    if (!insertPaperNoteTemplate(documentId, markdown, create))
      toast.error(t("请等待笔记就绪后再插入模板。"));
  };
  return (
    <>
      {initial && (
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled || status !== "ready"}
          data-note-editor-popup=""
          title={initial.name}
          onClick={() => insert(initial.body, true)}
        >
          <FilePlus2 />
          {t("新建笔记")}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          data-note-editor-popup=""
          disabled={disabled || status !== "ready"}
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("插入模板")}
              title={t("插入模板")}
            />
          }
        >
          <Files />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-note-editor-popup=""
          side="top"
          className="w-auto max-w-64"
        >
          {value.templates.map((item) => (
            <DropdownMenuItem key={item.name} onClick={() => insert(item.body)}>
              <span className="truncate">{item.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
