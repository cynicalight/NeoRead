import { t } from "./i18n";
import { useEffect, useId, useState } from "react";
import { Button } from "@neoread/ui/components/button";
import { Textarea } from "@neoread/ui/components/textarea";

export function ChatPromptSettings({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled: boolean;
  onSave: (value: string) => Promise<boolean>;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 id={`${id}-title`} className="min-w-0 text-sm font-medium">
          {t("问答提示词")}
        </h3>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || !value}
            onClick={async () => {
              if (await onSave("")) setDraft("");
            }}
          >
            {t("恢复默认")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || draft.trim() === value}
            onClick={() => void onSave(draft.trim())}
          >
            {t("保存提示词")}
          </Button>
        </div>
      </div>
      <Textarea
        aria-labelledby={`${id}-title`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        disabled={disabled}
        maxLength={6000}
        rows={4}
        placeholder={t(
          "例如：先给结论再展开，解释术语时保留英文，讲架构或流程时优先画图。",
        )}
      />
    </section>
  );
}
