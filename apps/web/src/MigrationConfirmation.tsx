import { t } from "./i18n";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@neoread/ui/components/alert-dialog";
import "./style.css";

declare global {
  interface Window {
    neoreadMigration?: { decide(confirmed: boolean): void };
  }
}

export function MigrationConfirmation() {
  const resume = new URLSearchParams(location.search).has("resume");
  const [pending, setPending] = useState(false);
  const [previewResult, setPreviewResult] = useState("");
  useEffect(() => {
    const theme = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle("dark", theme.matches);
    apply();
    theme.addEventListener("change", apply);
    return () => theme.removeEventListener("change", apply);
  }, []);
  const decide = (confirmed: boolean) => {
    if (pending) return;
    if (!window.neoreadMigration) {
      setPreviewResult(
        confirmed
          ? t("预览：已确认迁移，未操作数据。")
          : t("预览：已跳过迁移，将继续启动。"),
      );
      return;
    }
    setPending(true);
    window.neoreadMigration.decide(confirmed);
  };
  return (
    <>
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open) decide(false);
        }}
      >
        <AlertDialogContent showCloseButton={!pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {resume ? t("继续迁移 Reader 数据？") : t("迁移 Reader 数据？")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("请先退出旧版 Reader。")}
              {resume
                ? t("上次迁移还未完成，确认后将继续把数据复制到 NeoRead。")
                : t("发现旧版 Reader 的书库和配置，确认后会复制到 NeoRead。")}
              <br />
              {t("原有数据会完整保留。你也可以先跳过，之后再在设置中迁移。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="action">
            <AlertDialogAction disabled={pending} onClick={() => decide(true)}>
              {resume ? t("继续迁移") : t("迁移并启动")}
            </AlertDialogAction>
          </AlertDialogFooter>
          {previewResult && (
            <p role="status" className="text-sm text-muted-foreground">
              {previewResult}
            </p>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<MigrationConfirmation />);
