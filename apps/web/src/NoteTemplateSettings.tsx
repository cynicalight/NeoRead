import { useId, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { NoteTemplate } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import { t } from "./i18n";
import {
  loadNoteTemplates,
  saveNoteTemplates,
  useNoteTemplates,
} from "./note-templates";

export function NoteTemplateSettings() {
  const id = useId();
  const { value, status } = useNoteTemplates();
  const busy = status !== "ready";
  const waiting = status === "loading" || status === "saving";
  const [draft, setDraft] = useState<NoteTemplate & { original?: string }>();
  const templates = value?.templates ?? [];
  const defaultName = value?.defaultName ?? "";
  const name = draft?.name.trim();
  const duplicate = templates.some(
    (item) => item.name === name && name !== draft?.original,
  );
  const invalid = busy || !name || !draft?.body.trim() || duplicate;
  const reload = (status === "error" || status === "conflict") && (
    <div role="alert" className="text-sm text-destructive">
      {status === "conflict"
        ? t("其他窗口已修改模板，请重新读取后核对。")
        : t("笔记模板读取失败，原数据已保留。")}
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={() => {
          // Recheck the draft as a new template. A renamed, deleted or changed
          // template in the other window must not be silently replaced.
          if (draft) setDraft({ name: draft.name, body: draft.body });
          void loadNoteTemplates();
        }}
      >
        {status === "conflict" ? t("重新读取模板") : t("重试")}
      </Button>
    </div>
  );
  return (
    <section
      id="settings-note-templates"
      className="space-y-3"
      data-settings-block
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{t("论文笔记模板")}</h3>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setDraft({ name: "", body: "" })}
        >
          {t("添加模板")}
        </Button>
      </div>
      {!draft && reload}
      {templates.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("默认模板仅在点击「新建笔记」时使用。")}
        </p>
      )}
      {templates.map((item) => {
        const selected = item.name === defaultName;
        return (
          <div key={item.name} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate" title={item.name}>
              {item.name}
            </span>
            <Button
              variant={selected ? "secondary" : "ghost"}
              size="xs"
              aria-pressed={selected}
              disabled={busy}
              onClick={() =>
                void saveNoteTemplates({
                  templates,
                  defaultName: selected ? "" : item.name,
                })
              }
            >
              {selected ? t("取消默认") : t("设为默认")}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("编辑 {{name}}", { name: item.name })}
              disabled={busy}
              onClick={() => setDraft({ ...item, original: item.name })}
            >
              <Pencil />
            </Button>
            <Button
              variant="destructive-ghost"
              size="icon-sm"
              aria-label={t("删除 {{name}}", { name: item.name })}
              disabled={busy}
              onClick={() =>
                void saveNoteTemplates({
                  templates: templates.filter(
                    (other) => other.name !== item.name,
                  ),
                  defaultName: selected ? "" : defaultName,
                })
              }
            >
              <Trash2 />
            </Button>
          </div>
        );
      })}
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open && !waiting) setDraft(undefined);
        }}
      >
        {draft && (
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {draft.original ? t("编辑模板") : t("添加模板")}
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={async (event) => {
                event.preventDefault();
                if (invalid || !name) return;
                const next = { name, body: draft.body };
                if (
                  await saveNoteTemplates({
                    templates: draft.original
                      ? templates.map((item) =>
                          item.name === draft.original ? next : item,
                        )
                      : [...templates, next],
                    defaultName:
                      draft.original === defaultName ? name : defaultName,
                  })
                )
                  setDraft(undefined);
              }}
            >
              {reload}
              <label htmlFor={id} className="block text-sm">
                {t("模板名称")}
              </label>
              <Input
                id={id}
                maxLength={80}
                value={draft.name}
                disabled={busy}
                aria-invalid={duplicate}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
              {duplicate && (
                <p role="alert" className="text-sm text-destructive">
                  {t("模板名称已存在")}
                </p>
              )}
              <label htmlFor={id + "-body"} className="block text-sm">
                {t("模板内容（Markdown）")}
              </label>
              <Textarea
                id={id + "-body"}
                className="min-h-40 max-h-[40dvh] overflow-y-auto font-mono"
                maxLength={100000}
                value={draft.body}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
              <DialogFooter variant="action">
                <Button
                  type="button"
                  variant="outline"
                  disabled={waiting}
                  onClick={() => setDraft(undefined)}
                >
                  {t("取消")}
                </Button>
                <Button type="submit" disabled={invalid}>
                  {t("保存")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
