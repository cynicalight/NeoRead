import { useId } from "react";
import type { WorkbenchFolderPlan } from "@neoread/core";
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { libraryModes } from "../LibraryModeSwitcher";
import { t } from "../i18n";

export function WorkbenchFolderReview({
  plan,
  busy,
  pending,
  error,
  onApply,
}: {
  plan: WorkbenchFolderPlan;
  busy: boolean;
  pending: boolean;
  error?: string;
  onApply: () => void;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="mt-2 grid min-w-0 gap-3 rounded-lg border bg-background p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2">
        <h3 id={titleId} className="font-medium">
          {t("文件夹变更")}
        </h3>
        <Badge variant="secondary">{libraryModes[plan.library].label}</Badge>
        {plan.appliedAt && (
          <Badge variant="secondary" role="status">
            {t("已应用")}
          </Badge>
        )}
      </header>
      <ScrollArea
        className="min-w-0 [&>[data-slot=scroll-area-viewport]]:max-h-64 [&>[data-slot=scroll-area-viewport]]:overscroll-contain"
        viewportProps={{
          role: "group",
          "aria-label": t("变更明细"),
          tabIndex: 0,
        }}
      >
        <div className="grid min-w-0 gap-3 whitespace-pre-wrap wrap-anywhere">
          {plan.create.length > 0 && (
            <div>
              <h4 className="font-medium">{t("新建文件夹")}</h4>
              <ul className="list-disc ps-4">
                {plan.create.map((folder) => (
                  <li key={folder}>{folder}</li>
                ))}
              </ul>
            </div>
          )}
          {plan.assignments.length > 0 && (
            <div>
              <h4 className="font-medium">{t("文档归类")}</h4>
              <ul aria-label={t("文档归类")} className="divide-y">
                {plan.assignments.map(
                  ({ documentId, title, to, from, before }) => (
                    <li key={documentId} className="space-y-0.5 py-1.5">
                      <div className="font-medium">{title || documentId}</div>
                      {title && (
                        <div className="text-xs text-muted-foreground">
                          {t("ID：")}
                          {documentId}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-x-1">
                        <span className="text-muted-foreground">
                          {t("原有归类：")}
                        </span>
                        {before.length ? (
                          <ul className="flex min-w-0 flex-wrap gap-1">
                            {before.map((folder) => (
                              <li key={folder} className="rounded border px-1">
                                {folder}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          t("未分类")
                        )}
                      </div>
                      {from !== undefined && (
                        <div>
                          <span className="text-muted-foreground">
                            {t("移出：")}
                          </span>
                          {from}
                        </div>
                      )}
                      <div>
                        <span className="text-muted-foreground">
                          {t("归入：")}
                        </span>
                        {to}
                      </div>
                    </li>
                  ),
                )}
              </ul>
            </div>
          )}
        </div>
      </ScrollArea>
      {pending && (
        <p role="status" className="text-muted-foreground">
          {t("正在应用…")}
        </p>
      )}
      {!plan.appliedAt && !pending && !busy && (
        <Button
          type="button"
          className="justify-self-start"
          size="sm"
          onClick={onApply}
        >
          {t("确认应用")}
        </Button>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
