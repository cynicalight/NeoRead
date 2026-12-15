import { Columns2, FileText, Languages, Layers, WrapText } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { t } from "../i18n";
import type { ReadingMode } from "./reading-mode";

const modeIcons: Record<ReadingMode, LucideIcon> = {
  source: FileText,
  parallel: Columns2,
  reflow: WrapText,
  translation: Languages,
  levels: Layers,
};

const modeLabel = (mode: ReadingMode) =>
  ({
    source: t("原文"),
    parallel: t("对照"),
    reflow: t("重排"),
    translation: t("译文"),
    levels: t("分层"),
  })[mode];

/** The reader's mode switch; icon-only tabs keep their label for screen readers and a tooltip. */
export function ReadingModeTabs({
  value,
  modes,
  iconOnly,
  onChange,
}: {
  value: ReadingMode;
  modes: ReadingMode[];
  iconOnly: boolean;
  onChange: (mode: ReadingMode) => void;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const mode = modes.find((m) => m === next);
        if (mode) onChange(mode);
      }}
    >
      <TabsList>
        {modes.map((mode) => {
          const Icon = modeIcons[mode];
          const label = modeLabel(mode);
          const tour = mode === "parallel" ? "parallel-mode" : undefined;
          const content = (
            <>
              <Icon aria-hidden />
              <span className={iconOnly ? "sr-only" : undefined}>{label}</span>
            </>
          );
          if (!iconOnly)
            return (
              <TabsTrigger key={mode} value={mode} data-tour={tour}>
                {content}
              </TabsTrigger>
            );
          return (
            <Tooltip key={mode}>
              <TooltipTrigger
                render={
                  <TabsTrigger value={mode} data-tour={tour} className="px-2" />
                }
              >
                {content}
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          );
        })}
      </TabsList>
    </Tabs>
  );
}
