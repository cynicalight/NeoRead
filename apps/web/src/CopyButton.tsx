import { t } from "./i18n";
import {
  useEffect,
  useState,
  type ComponentProps,
  type MouseEvent,
} from "react";
import { Check, Copy, Sigma } from "lucide-react";
import { copyText } from "./chat/clipboard";
import { Button } from "@neoread/ui/components/button";

const COPIED_MS = 1500;

/** Icon-only copy button; a successful copy briefly turns it into a green check. */
export function CopyButton({
  label = t("复制"),
  onCopy,
  size = "icon-xs",
  variant = "ghost",
  iconClassName,
  icon: Icon = Copy,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick" | "children"> & {
  label?: string;
  /** Resolves false when the copy failed; the copy helper reports the error. */
  onCopy: (event: MouseEvent<HTMLButtonElement>) => boolean | Promise<boolean>;
  iconClassName?: string;
  icon?: typeof Copy;
}) {
  // Counts copies so a repeated click restarts the hold and replays the check.
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const current = copied ? t("已复制") : label;
  return (
    <Button
      size={size}
      variant={variant}
      aria-label={current}
      title={current}
      {...props}
      onClick={async (event) => {
        if (await onCopy(event)) setCopied((count) => count + 1);
      }}
    >
      {copied ? (
        <Check
          key={copied}
          aria-hidden="true"
          className={`chat-copy-check text-emerald-600 dark:text-emerald-400 ${iconClassName ?? ""}`}
        />
      ) : (
        <Icon aria-hidden="true" className={iconClassName} />
      )}
    </Button>
  );
}

export function CopyLatexButton({ tex }: { tex: string }) {
  return (
    <CopyButton
      key={tex}
      data-block-action="copy-latex"
      variant="secondary"
      label={t("复制 LaTeX")}
      icon={Sigma}
      onCopy={(event) => {
        event.stopPropagation();
        return copyText(tex);
      }}
    />
  );
}
