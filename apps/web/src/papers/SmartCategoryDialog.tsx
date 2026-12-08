import { useState } from "react";
import type { SmartCategory } from "@neoread/core";
import { sameTag } from "../library";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { pickedStyle } from "../picked";
import { t } from "../i18n";

/** Name a smart category and pick the tags its papers must all carry. */
export function SmartCategoryDialog({
  smart,
  tags,
  isNew,
  onSave,
  onClose,
}: {
  smart: SmartCategory;
  /** Tags used in the library, offered as choices. */
  tags: string[];
  isNew: boolean;
  onSave: (smart: SmartCategory) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(smart.name);
  const [chosen, setChosen] = useState<string[]>(smart.tags);
  // Chosen tags no paper carries yet stay listed so they can be removed.
  const choices = [
    ...tags,
    ...chosen.filter((tag) => !tags.some((t) => sameTag(t, tag))),
  ];
  const valid = name.trim() && [...name.trim()].length <= 40 && chosen.length;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isNew ? t("新建智能标签分类") : t("编辑智能标签分类")}
          </DialogTitle>
          <DialogDescription>
            {t("自动收录同时带有所选全部标签的论文")}
          </DialogDescription>
        </DialogHeader>
        <form
          id="smart-category"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            onSave({ ...smart, name: name.trim(), tags: chosen });
            onClose();
          }}
        >
          <Input
            autoFocus
            maxLength={40}
            aria-label={t("分类名")}
            placeholder={t("分类名")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {choices.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                {t("请选择需要的标签组合")}
              </p>
              <ToggleGroup
                multiple
                aria-label={t("所需标签")}
                size="sm"
                variant="outline"
                className="flex-wrap justify-start"
                value={chosen}
                onValueChange={(value: string[]) => setChosen(value)}
              >
                {choices.map((tag) => (
                  <ToggleGroupItem
                    key={tag}
                    value={chosen.find((item) => sameTag(item, tag)) ?? tag}
                    className={`px-2 text-xs ${pickedStyle}`}
                  >
                    #{tag}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("请先给论文加上一个标签吧！")}
            </p>
          )}
        </form>
        <DialogFooter variant="action">
          <Button type="submit" form="smart-category" disabled={!valid}>
            {isNew ? t("创建") : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
