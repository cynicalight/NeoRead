import { useState, type RefObject } from "react";
import { api, type InstalledSkill } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { Input } from "@neoread/ui/components/input";
import { t } from "../i18n";

export function InstallSkillDialog({
  returnFocus,
  onClose,
  onInstalled,
}: {
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onInstalled: (name: string, items: InstalledSkill[]) => void;
}) {
  const [url, setUrl] = useState("");
  const [approved, setApproved] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const busy = !!progress;
  async function install() {
    if (busy || !approved || !url.trim()) return;
    setError("");
    setProgress(t("正在获取并识别技能…"));
    try {
      const skill = await api.installSkill(url.trim(), approved);
      setProgress(t("正在检查技能目录…"));
      const items = await api.installedSkills();
      if (
        !items.some(
          (item) => item.name === skill.name && item.source === skill.source,
        )
      ) {
        setError(t("未能确认安装结果，请刷新技能列表。"));
        return;
      }
      onInstalled(skill.name, items);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t("无法安装技能，请检查链接和 Agent 配置。"),
      );
    } finally {
      setProgress("");
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        finalFocus={returnFocus}
        showCloseButton={!busy}
        className="max-h-[90dvh] gap-5 overflow-y-auto rounded-2xl p-6 sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">
            {t("从链接安装")}
          </DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void install();
          }}
        >
          <label className="grid gap-2 text-[0.9375rem]">
            {t("技能链接")}
            <Input
              className="min-h-10 rounded-xl"
              type="url"
              name="url"
              autoComplete="off"
              spellCheck={false}
              value={url}
              placeholder="https://github.com/…"
              required
              maxLength={2048}
              disabled={busy}
              onChange={(event) => {
                setUrl(event.currentTarget.value);
                setApproved(false);
                setError("");
              }}
            />
          </label>
          <p className="-mt-2 text-sm text-foreground/70">
            {t("粘贴公开的 GitHub 技能目录或 SKILL.md 链接。")}
          </p>
          <label className="flex items-start gap-2.5 text-sm leading-relaxed">
            <Checkbox
              className="mt-1"
              checked={approved}
              disabled={busy}
              onCheckedChange={setApproved}
            />
            {t("我信任此来源，允许 Agent 识别并安装到个人技能目录。")}
          </label>
          {busy && (
            <p role="status" className="text-sm text-foreground/75">
              {progress}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={onClose}
            >
              {t("取消")}
            </Button>
            <Button type="submit" disabled={!approved || busy || !url.trim()}>
              {t("安装")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
