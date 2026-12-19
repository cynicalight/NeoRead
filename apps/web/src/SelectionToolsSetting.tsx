import { selectionTools, type ReaderTheme } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { currentLanguage, t } from "./i18n";
import {
  selectionToolLabel,
  shownSelectionTools,
  withSelectionTool,
} from "./selection-tools";

/** Which tools the selection popover shows, chosen in one multi-select menu. */
export function SelectionToolsSetting({
  theme,
  setTheme,
}: {
  theme: Pick<ReaderTheme, "hiddenSelectionTools">;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}) {
  const shown = shownSelectionTools(theme);
  const summary =
    shown.size === selectionTools.length
      ? t("全部")
      : shown.size === 0
        ? t("无")
        : selectionTools
            .filter((tool) => shown.has(tool))
            .map(selectionToolLabel)
            .join(currentLanguage() === "en" ? ", " : "、");
  return (
    <div className="flex items-center justify-between gap-4 text-sm">
      <span id="selection-tools-label" className="shrink-0">
        {t("划词浮窗工具")}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              className="settings-select justify-between pr-2 pl-2.5 text-sm font-normal"
            />
          }
          aria-labelledby="selection-tools-label selection-tools-summary"
        >
          <span
            id="selection-tools-summary"
            className="truncate"
            title={summary}
          >
            {summary}
          </span>
          <ChevronDown className="size-4 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-44"
          aria-label={t("划词浮窗工具")}
        >
          {selectionTools.map((tool) => (
            <DropdownMenuCheckboxItem
              key={tool}
              checked={shown.has(tool)}
              closeOnClick={false}
              onCheckedChange={(checked) =>
                setTheme({
                  hiddenSelectionTools: withSelectionTool(theme, tool, checked),
                })
              }
            >
              {selectionToolLabel(tool)}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
