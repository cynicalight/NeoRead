import { PanelLeft } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { t } from "./i18n";
import { label, useBindings } from "./shortcuts/shortcuts";

/** Collapses or expands the sidebar. It sits beside quick find in the sidebar
 *  header and moves to the top of the icon rail when collapsed. Shared by the
 *  library and the workbench; the guided tour points at the library's. */
export function SidebarToggleButton({
  open,
  onToggle,
  tour = false,
}: {
  open: boolean;
  onToggle: () => void;
  tour?: boolean;
}) {
  const shortcut = label(useBindings().libraryLeft);
  return (
    <Button
      size="icon"
      variant="ghost"
      className="sidebar-toggle"
      data-tour={tour ? "sidebar-toggle" : undefined}
      aria-label={t("切换侧栏")}
      aria-expanded={open}
      title={t("切换侧栏（{{shortcut}}）", { shortcut })}
      onClick={onToggle}
    >
      <PanelLeft className="size-4.5" />
    </Button>
  );
}
