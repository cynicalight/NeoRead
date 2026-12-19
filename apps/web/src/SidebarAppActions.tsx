import { t } from "./i18n";
import { BookOpenText, Info, Settings2 } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { version } from "../../desktop/package.json";

/** Settings, guide and 关于 NeoRead. */
export function SidebarAppActions({
  onSettings,
  onAbout,
  onGuide,
  tour = !!onGuide,
}: {
  onSettings: () => void;
  onAbout: () => void;
  onGuide?: () => void;
  /** The guided tour points at the library's copy of these buttons. */
  tour?: boolean;
}) {
  return (
    <>
      <Button
        data-tour={tour ? "open-settings" : undefined}
        variant="ghost"
        className="nav-item"
        onClick={onSettings}
      >
        <Settings2 aria-hidden="true" />
        <span className="nav-label">{t("设置")}</span>
      </Button>
      {onGuide && (
        <Button
          data-tour={tour ? "guide" : undefined}
          variant="ghost"
          className="nav-item"
          onClick={onGuide}
        >
          <BookOpenText aria-hidden="true" className="size-4" />
          <span className="nav-label">{t("指南")}</span>
        </Button>
      )}
      <Button
        variant="ghost"
        className="nav-item"
        aria-label={t("关于 NeoRead")}
        title={t("关于 NeoRead")}
        onClick={onAbout}
      >
        <Info aria-hidden="true" className="size-4" />
        <span className="nav-label">
          {t("关于")}{" "}
          <span className="text-muted-foreground/70">({version})</span>
        </span>
      </Button>
    </>
  );
}
