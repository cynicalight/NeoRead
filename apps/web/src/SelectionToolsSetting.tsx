import { selectionTools, type ReaderTheme } from "@neoread/core";
import { Checkbox } from "@neoread/ui/components/checkbox";
import { t } from "./i18n";
import {
  selectionToolLabel,
  shownSelectionTools,
  withSelectionTool,
} from "./selection-tools";

export function SelectionToolsSetting({
  theme,
  setTheme,
}: {
  theme: Pick<ReaderTheme, "hiddenSelectionTools">;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}) {
  const shown = shownSelectionTools(theme);
  return (
    <fieldset>
      <legend className="mb-2 text-sm">{t("划词浮窗工具")}</legend>
      <div className="grid grid-cols-4 gap-x-4 gap-y-3">
        {selectionTools.map((tool) => (
          <label
            key={tool}
            htmlFor={`selection-tool-${tool}`}
            className="flex min-w-0 items-center gap-2 text-sm"
          >
            <Checkbox
              id={`selection-tool-${tool}`}
              checked={shown.has(tool)}
              onCheckedChange={(checked) =>
                setTheme({
                  hiddenSelectionTools: withSelectionTool(theme, tool, checked),
                })
              }
            />
            <span className="truncate">{selectionToolLabel(tool)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
