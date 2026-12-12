import { useState } from "react";
import { Brain } from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@neoread/ui/components/trace";
import { t } from "../i18n";

export function Thinking({
  text,
  active,
  incomplete = false,
  nested = false,
}: {
  text: string;
  active: boolean;
  incomplete?: boolean;
  nested?: boolean;
}) {
  const [open, setOpen] = useState<boolean>();
  // Some providers stream thinking that is only line breaks.
  if (!text.trim()) return null;
  return (
    <Trace className={nested ? undefined : "mb-2"}>
      <TraceCollapsible
        open={open ?? (active && !nested)}
        onOpenChange={setOpen}
      >
        <TraceCollapsibleTrigger>
          <TraceLine status={active ? "running" : undefined}>
            <TraceIcon>
              <Brain />
            </TraceIcon>
            <TraceTitle>
              {active && !nested
                ? t("正在思考…")
                : incomplete
                  ? t("思考过程（未完成）")
                  : t("思考过程")}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="max-h-80 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {text.trim()}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
