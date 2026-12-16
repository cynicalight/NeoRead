import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { t } from "./i18n";

/** Icon button that expands or collapses a clamped block of text. */
export function ExpandToggle({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const label = open ? t("收起") : t("展开全文");
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={() => onOpenChange(!open)}
    >
      {open ? <ChevronUp /> : <ChevronDown />}
    </Button>
  );
}
