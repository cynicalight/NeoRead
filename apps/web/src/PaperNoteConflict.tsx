import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@neoread/ui/components/dialog";
import { Textarea } from "@neoread/ui/components/textarea";
import { copyText } from "./chat/clipboard";
import { t } from "./i18n";
import type { getPaperNote } from "./paper-note-state";

export function PaperNoteConflict({
  note,
}: {
  note: ReturnType<typeof getPaperNote>;
}) {
  const { body, remote, error } = note.getSnapshot();
  return (
    <Dialog>
      <DialogTrigger render={<Button size="xs" variant="outline" />}>
        {t("处理冲突")}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("论文笔记保存冲突")}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t(
            "自动保存已暂停。选择一个版本会放弃另一个版本，请先复制需要保留的内容。",
          )}
        </p>
        <div className="flex items-center justify-between text-sm">
          {t("本地草稿")}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void copyText(body, t("已复制"))}
          >
            {t("复制草稿")}
          </Button>
        </div>
        <Textarea
          readOnly
          aria-label={t("本地草稿")}
          value={body}
          className="max-h-[22dvh] overflow-y-auto font-mono"
        />
        {remote ? (
          <>
            <span className="text-sm">{t("书库版本")}</span>
            <Textarea
              readOnly
              aria-label={t("书库版本")}
              value={remote.body}
              className="max-h-[22dvh] overflow-y-auto font-mono"
            />
            <DialogFooter variant="action">
              <Button
                variant="outline"
                onClick={() => void note.resolveConflict("remote")}
              >
                {t("使用书库版本")}
              </Button>
              <Button
                onClick={() =>
                  void note.resolveConflict("local").catch(() => {})
                }
              >
                {t("用草稿替换书库版本")}
              </Button>
            </DialogFooter>
          </>
        ) : error ? (
          <div role="alert" className="text-sm text-destructive">
            {error}
            <Button variant="link" onClick={() => void note.readConflict()}>
              {t("重试")}
            </Button>
          </div>
        ) : (
          <span role="status">{t("读取中…")}</span>
        )}
      </DialogContent>
    </Dialog>
  );
}
