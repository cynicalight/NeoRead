import { useEffect } from "react";
import { create } from "zustand";
import { api, type NoteTemplatePreferences } from "@neoread/api";
import { toast } from "sonner";
import { reportDiagnostic } from "./diagnostics";
import { t } from "./i18n";

// Like paper-note-state, shared by editors and settings in this library session.
const usePreferences = create<{
  value?: NoteTemplatePreferences;
  status: "idle" | "loading" | "ready" | "saving" | "error" | "conflict";
}>(() => ({ status: "idle" }));

function parse(
  value: Partial<NoteTemplatePreferences>,
): NoteTemplatePreferences {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid preferences");
  if (!Object.keys(value).length) return { templates: [], defaultName: "" };
  const { templates, defaultName, revision } = value;
  if (
    (revision !== undefined && (typeof revision !== "string" || !revision)) ||
    !Array.isArray(templates) ||
    !templates.every(
      (item) =>
        item &&
        typeof item.name === "string" &&
        item.name.trim() &&
        item.name.trim() === item.name &&
        typeof item.body === "string" &&
        item.body.trim(),
    ) ||
    new Set(templates.map((item) => item.name)).size !== templates.length ||
    typeof defaultName !== "string" ||
    (defaultName && !templates.some((item) => item.name === defaultName))
  )
    throw new Error("invalid templates");
  return { templates, defaultName, revision };
}

export async function loadNoteTemplates() {
  const { status } = usePreferences.getState();
  if (status !== "idle" && status !== "error" && status !== "conflict") return;
  usePreferences.setState({ status: "loading" });
  let reason = "read_failed";
  try {
    const result = await api.noteTemplates();
    reason = "invalid_preferences";
    usePreferences.setState({ value: parse(result), status: "ready" });
  } catch {
    usePreferences.setState({ status: "error" });
    reportDiagnostic({
      level: "error",
      event: "note_templates.load_failed",
      detail: `reason=${reason}`,
    });
  }
}

export function useNoteTemplates() {
  const state = usePreferences();
  useEffect(() => {
    if (usePreferences.getState().status === "idle") void loadNoteTemplates();
  }, []);
  return state;
}

export async function saveNoteTemplates(value: NoteTemplatePreferences) {
  const current = usePreferences.getState();
  if (current.status !== "ready") return false;
  usePreferences.setState({ status: "saving" });
  try {
    const saved = await api.saveNoteTemplates({
      ...value,
      revision: current.value?.revision,
    });
    usePreferences.setState({ value: parse(saved), status: "ready" });
    return true;
  } catch (error) {
    if ((error as { status?: number })?.status === 409) {
      usePreferences.setState({ status: "conflict" });
      reportDiagnostic({ level: "warn", event: "note_templates.conflict" });
      return false;
    }
    usePreferences.setState({ status: "ready" });
    reportDiagnostic({
      level: "error",
      event: "note_templates.save_failed",
      detail: "reason=write_failed",
    });
    toast.error(t("笔记模板保存失败，请检查模板大小后重试。"));
    return false;
  }
}
