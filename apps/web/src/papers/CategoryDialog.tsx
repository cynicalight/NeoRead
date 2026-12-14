import { useState } from "react";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { t } from "../i18n";
import { pickedStyle } from "../picked";

/** Names a new category, or picks existing tags plus an optional new one;
 *  `count` papers receive them on save. */
export function CategoryDialog({
  count,
  itemLabel = t("篇论文"),
  parent,
  kind = "category",
  suggestions = [],
  onSave,
  onClose,
}: {
  count: number;
  itemLabel?: string;
  parent?: string;
  kind?: "category" | "tag";
  suggestions?: string[];
  onSave: (names: string[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const tag = kind === "tag";
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const typed = tag ? name.trim().replace(/^#/, "").trim() : name.trim();
  const names = [...chosen, ...(typed ? [typed] : [])];
  const save = async () => {
    if (!names.length || saving) return;
    setSaving(true);
    try {
      if (await onSave(names)) onClose();
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {tag ? t("新标签") : parent ? t("新建子分类") : t("新建分类")}
          </DialogTitle>
          <DialogDescription className={count || parent ? "" : "sr-only"}>
            {[
              parent &&
                t("位于“{{parent}}”", {
                  parent: parent.replaceAll("/", " / "),
                }),
              count &&
                (tag
                  ? t("加到所选的 {{count}} {{item}}", {
                      count,
                      item: itemLabel,
                    })
                  : t("放入所选的 {{count}} {{item}}", {
                      count,
                      item: itemLabel,
                    })),
            ]
              .filter(Boolean)
              .join(t("，")) || tag
              ? t("输入标签名")
              : t("输入分类名")}
          </DialogDescription>
        </DialogHeader>
        {tag && suggestions.length > 0 && (
          <ToggleGroup
            multiple
            aria-label={t("已有标签")}
            size="sm"
            variant="outline"
            className="max-h-40 flex-wrap justify-start overflow-y-auto"
            value={chosen}
            disabled={saving}
            onValueChange={(value: string[]) => setChosen(value)}
          >
            {suggestions.map((item) => (
              <ToggleGroupItem
                key={item}
                value={item}
                className={`px-2 text-xs ${pickedStyle}`}
              >
                #{item}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input
            autoFocus
            maxLength={40}
            aria-label={tag ? t("标签名") : t("分类名")}
            placeholder={
              tag && suggestions.length
                ? t("上方选择已有标签，或者输入自定义标签")
                : tag
                  ? t("标签名")
                  : t("分类名")
            }
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" disabled={!names.length || saving}>
            {tag ? t("添加") : t("创建")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
