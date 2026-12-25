import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";

const previewHeight = 240;

export function ToolTraceContent({ children }: { children: ReactNode }) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Cap the first frame too, before the outer panel measures its opening height.
  const preview = !expanded && typeof ResizeObserver !== "undefined";
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    // Observe the natural height even while its parent clips the preview.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setLong(entry.contentRect.height > previewHeight);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!expanded && toggle.current === document.activeElement)
      toggle.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  return (
    <>
      <div
        id={id}
        className={
          long && preview
            ? "overflow-clip [mask-image:linear-gradient(black_85%,transparent)]"
            : undefined
        }
        style={preview ? { maxHeight: previewHeight } : undefined}
        onFocusCapture={(event) => {
          if (
            long &&
            !expanded &&
            event.target.getBoundingClientRect().bottom >
              event.currentTarget.getBoundingClientRect().bottom
          )
            setExpanded(true);
        }}
      >
        <div ref={content} className="flow-root min-w-0 space-y-2">
          {children}
        </div>
      </div>
      {long && (
        <Button
          ref={toggle}
          variant="ghost"
          size="xs"
          className="mt-1 px-1.5 font-normal text-muted-foreground"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown
            aria-hidden="true"
            className={expanded ? "rotate-180" : ""}
          />
          {expanded ? t("收起") : t("展开全部")}
        </Button>
      )}
    </>
  );
}
