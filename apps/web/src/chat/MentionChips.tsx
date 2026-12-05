import type { ChatMention } from "@neoread/core";
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";
import { X } from "lucide-react";

export function MentionChips({
  mentions,
  onRemove,
}: {
  mentions?: ChatMention[];
  onRemove?: (index: number) => void;
}) {
  if (!mentions?.length) return null;
  return (
    <div className="mb-1 flex flex-wrap gap-1" aria-label="提及">
      {mentions.map((mention, index) => (
        <Badge
          key={`${mention.kind}:${mention.id ?? mention.value ?? mention.label}:${index}`}
          variant="outline"
          className="max-w-full gap-0.5 text-muted-foreground"
        >
          <span className="truncate" title={mention.label}>
            @{mention.label}
          </span>
          {onRemove && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="-mr-1 size-4 motion-reduce:transition-none motion-reduce:active:translate-none"
              aria-label={`移除提及 ${mention.label}`}
              onClick={() => onRemove(index)}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </Badge>
      ))}
    </div>
  );
}
