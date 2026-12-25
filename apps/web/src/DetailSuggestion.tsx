import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";

export function DetailSuggestion({
  children,
  dismissLabel,
  dismiss,
  disabled,
}: {
  children: ReactNode;
  dismissLabel: string;
  dismiss: () => void;
  disabled?: boolean;
}) {
  return (
    <Badge
      variant="secondary"
      className="paper-title-suggestion !h-auto !overflow-visible !p-0 !whitespace-normal"
    >
      {children}
      <Button
        variant="destructive-ghost"
        size="icon"
        className="paper-title-suggestion-dismiss"
        aria-label={dismissLabel}
        title={dismissLabel}
        disabled={disabled}
        onClick={dismiss}
      >
        <X />
      </Button>
    </Badge>
  );
}
