import { useLayoutEffect, useRef, useState } from "react";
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
  open,
  onOpenChange,
  initialScrollTop = 0,
  onScrollTop,
}: {
  text: string;
  active: boolean;
  incomplete?: boolean;
  nested?: boolean;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  initialScrollTop?: number;
  onScrollTop?: (scrollTop: number) => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const isOpen = open ?? localOpen;
  const handleOpenChange = onOpenChange ?? setLocalOpen;
  useLayoutEffect(() => {
    if (isOpen && initialScrollTop > 0 && contentRef.current) {
      contentRef.current.scrollTop = initialScrollTop;
    }
  }, []);
  // Some providers stream thinking that is only line breaks.
  if (!text.trim()) return null;
  return (
    <Trace className={nested ? undefined : "mb-2"}>
      <TraceCollapsible open={isOpen} onOpenChange={handleOpenChange}>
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
        <TraceCollapsibleContent keepMounted>
          <div
            ref={contentRef}
            onScroll={(event) => onScrollTop?.(event.currentTarget.scrollTop)}
            className="max-h-80 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {text.trim()}
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
