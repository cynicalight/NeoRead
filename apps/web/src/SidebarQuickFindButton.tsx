import { Search } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { t } from "./i18n";
import { isMac } from "./shortcuts/shortcuts";

/** The sidebar header's quick-find button, shared by the library and the workbench. */
export function SidebarQuickFindButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      size="icon"
      variant="ghost"
      aria-label={t("快速查找")}
      aria-keyshortcuts={isMac() ? "Meta+K" : "Control+K"}
      title={t("快速查找（{{shortcut}}）", {
        shortcut: isMac() ? "⌘ K" : "Ctrl + K",
      })}
      onClick={onClick}
    >
      <Search className="size-4.5" />
    </Button>
  );
}
