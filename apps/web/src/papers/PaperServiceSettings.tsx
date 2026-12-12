import { useEffect, useState } from "react";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { toast } from "sonner";
import { updateLibraryPreferences, useReaderStore } from "../store";
import { t } from "../i18n";

export function PaperServiceSettings({ open }: { open: boolean }) {
  const savedEmail = useReaderStore(
    (s) => s.libraryPreferences.crossrefEmail ?? "",
  );
  const [email, setEmail] = useState(savedEmail);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setEmail(savedEmail);
  }, [open, savedEmail]);

  return (
    <section>
      <h3 className="mb-3 text-sm font-medium">{t("论文信息服务")}</h3>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const previous = savedEmail;
          const next = email.trim();
          setSaving(true);
          try {
            await updateLibraryPreferences({ crossrefEmail: next });
            toast.success(
              next
                ? t("Crossref 联系邮箱已保存")
                : t("Crossref 联系邮箱已清除"),
            );
          } catch (error) {
            const state = useReaderStore.getState();
            if (state.libraryPreferences.crossrefEmail === next) {
              state.setLibraryPreferences({
                ...state.libraryPreferences,
                crossrefEmail: previous,
              });
            }
            toast.error((error as Error).message);
          } finally {
            setSaving(false);
          }
        }}
      >
        <div className="flex items-center gap-2">
          <label htmlFor="crossref-email" className="shrink-0 text-sm">
            {t("Crossref 联系邮箱")}
          </label>
          <Input
            id="crossref-email"
            name="crossrefEmail"
            type="email"
            autoComplete="email"
            maxLength={254}
            aria-describedby="crossref-email-help"
            value={email}
            disabled={saving}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={saving || email.trim() === savedEmail}
          >
            {saving ? t("保存中…") : t("保存")}
          </Button>
        </div>
        <p
          id="crossref-email-help"
          className="mt-2 text-xs leading-5 text-muted-foreground"
        >
          {t(
            "可选。Crossref 用于查询 DOI 和补全论文信息。填写可联系到你的邮箱后，可使用服务商提供的更高请求额度，无需注册。请求额度由 Crossref 限制，NeoRead 不额外设置此项额度。邮箱仅随 Crossref 查询发送给该服务商；填写后仍可能触发限流。留空并保存可清除。",
          )}
        </p>
      </form>
    </section>
  );
}
