import { t } from "./i18n";
import { BookOpenText, Info, Settings2 } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { version } from "../../desktop/package.json";

export function SidebarAppActions({
  onSettings,
  onAbout,
  onGuide,
}: {
  onSettings: () => void;
  onAbout: () => void;
  onGuide?: () => void;
}) {
  return (
    <>
      <Button
        data-tour={onGuide ? "open-settings" : undefined}
        variant="ghost"
        className="nav-item"
        onClick={onSettings}
      >
        <Settings2 aria-hidden="true" />
        {t("设置")}
      </Button>
      {onGuide && (
        <Button
          data-tour="guide"
          variant="ghost"
          className="nav-item"
          onClick={onGuide}
        >
          <BookOpenText aria-hidden="true" className="size-4" />
          {t("指南")}
        </Button>
      )}
      <Button
        variant="ghost"
        className="nav-item"
        aria-label={t("关于 NeoRead")}
        onClick={onAbout}
      >
        <Info aria-hidden="true" className="size-4" />
        <span>
          {t("关于")}{" "}
          <span className="text-muted-foreground/70">({version})</span>
        </span>
      </Button>
    </>
  );
}
