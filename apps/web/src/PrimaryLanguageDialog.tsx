import { useState } from "react";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { PrimaryLanguagePicker } from "./PrimaryLanguagePicker";
import type { PrimaryLanguage } from "./primary-language";

/**
 * Asked once, on the first launch after installing a version that knows the
 * reader's first language. The choice is stored locally and changes only from
 * settings afterwards, so there is no way to dismiss this unanswered.
 */
export function PrimaryLanguageDialog({
  open,
  onChoose,
}: {
  open: boolean;
  onChoose: (language: PrimaryLanguage) => void;
}) {
  const [language, setLanguage] = useState<PrimaryLanguage>("zh");
  return (
    <Dialog open={open} onOpenChange={() => {}}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex flex-col gap-0.5">
            <span>选择你的首语言</span>
            <span lang="en">Choose your first language</span>
          </DialogTitle>
          <DialogDescription className="flex flex-col gap-2">
            <span>
              <strong className="font-semibold text-foreground">
                首语言应该选择你的母语，
              </strong>
              与首语言相同的文档不会翻译，也只保留原文和重排。之后可在设置 →
              显示中更改。
            </span>
            <span lang="en">
              <strong className="font-semibold text-foreground">
                Pick your native language.
              </strong>{" "}
              Documents already in it are not translated and keep only the
              original and reflow views. You can change this later in Settings →
              Display.
            </span>
          </DialogDescription>
        </DialogHeader>
        <PrimaryLanguagePicker value={language} onChange={setLanguage} />
        <Button className="w-full" onClick={() => onChoose(language)}>
          继续 / Continue
        </Button>
      </DialogContent>
    </Dialog>
  );
}
