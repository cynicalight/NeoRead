import { useState } from "react";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  PrimaryLanguagePicker,
  type PrimaryLanguage,
} from "./PrimaryLanguagePicker";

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
          <DialogTitle>选择你的首语言</DialogTitle>
          <DialogDescription>
            <strong className="font-semibold text-foreground">
              首语言应该选择你的母语，
            </strong>
            与首语言相同的文档不会翻译，也只保留原文的阅读模式。之后可在设置 →
            阅读中更改。
          </DialogDescription>
        </DialogHeader>
        <PrimaryLanguagePicker value={language} onChange={setLanguage} />
        <Button className="w-full" onClick={() => onChoose(language)}>
          继续
        </Button>
      </DialogContent>
    </Dialog>
  );
}
