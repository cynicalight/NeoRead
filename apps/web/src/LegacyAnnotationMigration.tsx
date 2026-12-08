import { useRef, useState } from "react";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { LoaderCircle } from "lucide-react";
import { t } from "./i18n";

export function LegacyAnnotationMigration() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="text-sm font-medium">{t("旧版批注迁移")}</h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("迁移旧版批注，并修复旧 EPUB 批注的显示顺序。")}
          </p>
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={busy}
          onClick={async () => {
            if (lock.current) return;
            lock.current = true;
            setBusy(true);
            setNotice("");
            try {
              const result = await api.migrateLegacyAnnotations();
              setNotice(
                t("已迁移 {{count}} 条旧版批注", { count: result.migrated }) +
                  (result.skipped
                    ? t("，{{count}} 项暂未迁移", { count: result.skipped })
                    : "") +
                  (result.failed
                    ? t("，{{count}} 个文档迁移失败，请查看诊断日志后重试", {
                        count: result.failed,
                      })
                    : "") +
                  t("。"),
              );
            } catch {
              setNotice(t("旧版批注迁移未完成，请重试。已保存的批注会保留。"));
            } finally {
              lock.current = false;
              setBusy(false);
            }
          }}
        >
          {busy && (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" />
          )}
          {busy ? t("迁移中…") : t("开始")}
        </Button>
      </div>

      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
    </div>
  );
}
