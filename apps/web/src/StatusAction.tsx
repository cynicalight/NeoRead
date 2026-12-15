import { RotateCw } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { cn } from "@neoread/ui/lib/utils";

/**
 * Icon-only recovery action placed inline right after an error or status
 * message, so it follows the last word when the message wraps.
 */
export function StatusAction({
  label,
  onClick,
  disabled,
  className,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className={cn(
        "-my-1.5 ms-0.5 size-5 align-middle text-current opacity-80 hover:opacity-100",
        className,
      )}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <RotateCw aria-hidden="true" />
    </Button>
  );
}
