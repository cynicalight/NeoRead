import { useEffect, useRef, useState } from "react";
import { api, type FootnoteTemplate } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import { t } from "../i18n";
import { footnoteStyle, templateFields } from "./footnote-template";

export function FootnoteTemplateEditor({
  template,
  saving,
  onSavingChange,
  onChange,
}: {
  template: FootnoteTemplate;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onChange: (template: FootnoteTemplate) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [templates, setTemplates] = useState<FootnoteTemplate[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void api.footnoteTemplates().then(
      ({ templates }) => {
        if (alive) setTemplates(templates ?? []);
      },
      () => {
        if (alive) setError(t("读取模板失败，请重新打开文档首选项。"));
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  const saved = templates?.find((item) => item.name === template.name.trim());
  async function save() {
    if (!templates) return;
    const next = { ...template, name: template.name.trim() };
    onSavingChange(true);
    try {
      footnoteStyle(next);
      const result = await api.saveFootnoteTemplates([
        ...templates.filter((item) => item.name !== next.name),
        next,
      ]);
      setTemplates(result.templates);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      onSavingChange(false);
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Input
          aria-label={t("模板名称")}
          placeholder={t("模板名称")}
          disabled={saving}
          maxLength={80}
          value={template.name}
          onChange={(e) => onChange({ ...template, name: e.target.value })}
        />
        {!!templates?.length && (
          <Select<string>
            disabled={saving}
            value={null}
            onValueChange={(name) => {
              const selected = templates.find((item) => item.name === name);
              if (selected) onChange(selected);
            }}
          >
            <SelectTrigger aria-label={t("已存模板")}>
              <SelectValue placeholder={t("已存模板")} />
            </SelectTrigger>
            <SelectContent>
              {templates.map((item) => (
                <SelectItem key={item.name} value={item.name}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <label className="flex flex-col gap-1.5 font-medium">
        {t("脚注格式")}
        <Textarea
          ref={input}
          className="max-h-32 font-normal"
          rows={2}
          disabled={saving}
          maxLength={1000}
          value={template.pattern}
          onChange={(e) => onChange({ ...template, pattern: e.target.value })}
        />
      </label>
      <div className="flex justify-between gap-2">
        <Select<string>
          disabled={saving}
          value={null}
          onValueChange={(field) => {
            const area = input.current;
            if (!area || !field) return;
            const token = `{${field}}`;
            const { selectionStart, selectionEnd, value } = area;
            const pattern =
              value.slice(0, selectionStart) +
              token +
              value.slice(selectionEnd);
            if (pattern.length > area.maxLength) return;
            onChange({ ...template, pattern });
            requestAnimationFrame(() => {
              area.focus();
              const end = selectionStart + token.length;
              area.setSelectionRange(end, end);
            });
          }}
        >
          <SelectTrigger size="sm" aria-label={t("插入字段")}>
            <SelectValue placeholder={t("插入字段")} />
          </SelectTrigger>
          <SelectContent>
            {templateFields.map((field) => (
              <SelectItem key={field} value={field}>
                {t(field)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!templates || saving || saved?.pattern === template.pattern}
          onClick={() => void save()}
        >
          {saved
            ? saved.pattern === template.pattern
              ? t("已保存")
              : t("更新同名模板")
            : t("保存模板")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
