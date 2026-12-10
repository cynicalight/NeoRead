import { useState } from "react";
import type { ActionProposal, ActionProposalItem } from "@neoread/core";
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import { ChevronDown } from "lucide-react";
import { hasUnsavedPaperNote } from "../paper-note-state";
import { statusLabels } from "../papers/model";
import { useReaderStore } from "../store";
import type { ProposalSelection } from "./proposal-actions";

const titles = {
  paper_edits: "论文修改",
  note_update: "笔记更新",
  annotation: "批注修改",
};
const statuses = {
  pending: "待确认",
  partial: "部分应用",
  applied: "已应用",
  dismissed: "已忽略",
};
const itemStatuses = { applied: "已应用", failed: "失败", skipped: "已跳过" };
const noteModes = new Map([
  ["append", "追加笔记"],
  ["replace_section", "替换章节"],
  ["replace_all", "替换全文"],
]);
const annotationKinds = new Map([
  ["note", "新建批注"],
  ["highlight", "新建高亮"],
  ["question", "新建问题"],
  ["underline", "新建下划线"],
]);
const errorLabels = new Map([
  ["note_conflict", "笔记已在提案生成后修改"],
  ["folders_conflict", "论文分类已变更。请让 AI 根据当前分类重新生成提案。"],
  [
    "paper_conflict",
    "待修改的论文信息已变更。请让 AI 根据当前信息重新生成提案。",
  ],
  ["question_conflict", "提问批注已变更。请让 AI 根据当前批注重新生成提案。"],
  ["invalid_document", "论文已不可用"],
  ["invalid_relation", "关联论文已不可用"],
  ["invalid_question", "批注问题已不可用"],
  ["unverified_anchor", "无法确认引文位置"],
  ["relation_limit", "关联论文数已达上限"],
  ["apply_failed", "未能保存更改"],
]);
const stringValue = (value: unknown) =>
  typeof value === "string" ? value : "";
const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
const membershipFields = [
  ["tags", "标签", "addTags", "removeTags"],
  ["folders", "分类", "addFolders", "removeFolders"],
  ["related", "关联论文", "addRelatedIds", "removeRelatedIds"],
] as const;
const scalarFields = [
  ["remark", "setRemark", "备注"],
  ["readingStatus", "setReadingStatus", "阅读状态"],
  ["favorite", "setFavorite", "收藏"],
  ["rating", "setRating", "评分"],
] as const;
function scalarText(field: string, value: unknown) {
  if (
    field === "readingStatus" &&
    (value === "unread" || value === "reading" || value === "done")
  )
    return statusLabels[value];
  if (typeof value === "boolean") return value ? "已收藏" : "未收藏";
  if (typeof value === "number") return value === 0 ? "未评分" : `${value} / 5`;
  return stringValue(value) || "无";
}

function ConflictComparison({ item }: { item: ActionProposalItem }) {
  if (!item.current || item.status !== "failed") return null;
  const rows: [string, string, string][] = [];
  const { current, after, payload } = item;
  if (item.kind === "paper_edits") {
    for (const [field, change, label] of scalarFields) {
      if (field in current)
        rows.push([
          label,
          scalarText(field, current[field]),
          scalarText(field, after?.[field] ?? payload[change]),
        ]);
    }
    if ("folders" in current)
      rows.push([
        "分类",
        stringList(current.folders).join("、") || "无",
        stringList(after?.folders).join("、") || "无",
      ]);
  } else if (item.kind === "annotation") {
    if ("note" in current)
      rows.push([
        "批注内容",
        stringValue(current.note) || "（空白）",
        stringValue(payload.note) || "（空白）",
      ]);
    if ("resolved" in current)
      rows.push([
        "问题状态",
        current.resolved ? "已解决" : "未解决",
        payload.resolved ? "已解决" : "未解决",
      ]);
    if ("answerId" in current)
      rows.push([
        "关联回答",
        stringValue(current.answerId) || "未关联",
        "本条 AI 回复",
      ]);
  }
  if (!rows.length) return null;
  return (
    <table className="w-full table-fixed text-left">
      <caption className="sr-only">冲突字段对比</caption>
      <thead className="text-muted-foreground">
        <tr>
          <th scope="col" className="w-16">
            字段
          </th>
          <th scope="col">确认时的值</th>
          <th scope="col">提案值</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, actual, proposed]) => (
          <tr key={label} className="align-top">
            <th scope="row" className="font-medium">
              {label}
            </th>
            {[actual, proposed].map((value, i) => (
              <td key={i} className="whitespace-pre-wrap break-words pr-2">
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PaperEdits({ item }: { item: ActionProposalItem }) {
  const documents = useReaderStore((state) => state.documents);
  return (
    <>
      <div className="flex flex-wrap gap-1 empty:hidden">
        {membershipFields.map(([field, label, addKey, removeKey]) => {
          const before = stringList(item.before?.[field]);
          const after = stringList(item.after?.[field]);
          const hasSnapshots =
            item.before?.[field] !== undefined &&
            item.after?.[field] !== undefined;
          const added = hasSnapshots
            ? after.filter((value) => !before.includes(value))
            : stringList(item.payload[addKey]);
          const removed = hasSnapshots
            ? before.filter((value) => !after.includes(value))
            : stringList(item.payload[removeKey]);
          const changes = [
            ["+", added],
            ["-", removed],
          ] as const;
          return changes.flatMap(([sign, values]) =>
            values.map((value) => {
              const target =
                field === "related"
                  ? documents.find((doc) => doc.id === value)?.title
                  : undefined;
              return (
                <span
                  key={`${field}:${sign}:${value}`}
                  className="rounded bg-muted px-1.5"
                >
                  {sign}
                  {label} {target || value}
                </span>
              );
            }),
          );
        })}
      </div>
      {scalarFields.map(([field, change, label]) => {
        const after = item.after?.[field] ?? item.payload[change];
        if (after === undefined) return null;
        const before = item.before?.[field];
        return (
          <div key={field}>
            <span className="text-muted-foreground">{label} </span>
            {before !== undefined && (
              <span className="text-muted-foreground">
                {scalarText(field, before)} →{" "}
              </span>
            )}
            {scalarText(field, after)}
          </div>
        );
      })}
    </>
  );
}

function NotePreview({
  content,
  label,
  defaultOpen = false,
}: {
  content: string;
  label: string;
  defaultOpen?: boolean;
}) {
  return (
    <Collapsible defaultOpen={defaultOpen}>
      <CollapsibleTrigger
        render={<Button variant="ghost" size="xs" />}
        className="-ml-2 text-muted-foreground [&[aria-expanded=true]>svg]:rotate-180"
      >
        {label}
        <ChevronDown aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted p-2">
          {content || "（空白）"}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ItemPreview({
  item,
  conflict,
}: {
  item: ActionProposalItem;
  conflict: boolean;
}) {
  const { payload, after } = item;
  if (item.kind === "paper_edits") return <PaperEdits item={item} />;
  if (item.kind === "note_update") {
    const content = payload.content ?? payload.text ?? after?.body;
    const mode = stringValue(payload.mode);
    const heading = stringValue(payload.heading);
    const fullBody = payload.afterBody ?? after?.body;
    return (
      <>
        <div>
          {noteModes.get(mode) ?? "笔记更新"}
          {mode === "replace_section" && heading && ` · ${heading}`}
        </div>
        {typeof content === "string" && (
          <NotePreview
            content={content}
            label="预览内容"
            defaultOpen={
              content.length <= 240 && content.split("\n").length <= 4
            }
          />
        )}
        {conflict && typeof fullBody === "string" && fullBody !== content && (
          <NotePreview content={fullBody} label="查看覆盖后的全文" />
        )}
      </>
    );
  }
  const annotation =
    after ?? (payload.annotation as ActionProposalItem["after"]);
  const reply = payload.action === "answer_question";
  const quote = stringValue(annotation?.quote ?? item.before?.quote);
  const note = stringValue(payload.note ?? annotation?.note);
  const resolved = payload.resolved ?? annotation?.resolved;
  return (
    <>
      <div>
        {reply
          ? "回复批注问题"
          : (annotationKinds.get(stringValue(annotation?.kind)) ?? "新建批注")}
        {reply && (
          <span className="ml-2 text-muted-foreground">
            {resolved ? "已解决" : "未解决"}
          </span>
        )}
      </div>
      {quote && (
        <blockquote className="line-clamp-2 border-l-2 pl-2 text-muted-foreground">
          {quote}
        </blockquote>
      )}
      {note && <p className="whitespace-pre-wrap">{note}</p>}
      {stringList(annotation?.tags).map((tag) => (
        <Badge key={tag} variant="secondary">
          #{tag}
        </Badge>
      ))}
    </>
  );
}

export function ProposalCard({
  proposal,
  streaming = false,
  onApply,
  onDismiss,
}: {
  proposal: ActionProposal;
  streaming?: boolean;
  onApply: (request: ProposalSelection) => Promise<void>;
  onDismiss: () => Promise<void>;
}) {
  const [unchecked, setUnchecked] = useState<string[]>([]);
  const [dirtyNotes, setDirtyNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editable =
    proposal.status === "pending" || proposal.status === "partial";
  const candidates = editable
    ? proposal.items.filter(
        (item) =>
          !item.status || item.status === "pending" || item.status === "failed",
      )
    : [];
  const selected = candidates.filter((item) => !unchecked.includes(item.id));
  const conflict = (item: ActionProposalItem) =>
    item.kind === "note_update" &&
    (item.error === "note_conflict" || dirtyNotes.includes(item.id));
  const needsForce = selected.some(conflict);
  const locked = busy || streaming;
  const run = async (action: () => Promise<void>) => {
    if (locked) return;
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "未能保存提案");
    } finally {
      setBusy(false);
    }
  };
  const apply = (force: boolean) => {
    if (locked || !selected.length) return;
    const dirty = selected.filter(
      (item) =>
        item.kind === "note_update" && hasUnsavedPaperNote(item.documentId),
    );
    if (dirty.some((item) => !conflict(item))) {
      setDirtyNotes([
        ...new Set([...dirtyNotes, ...dirty.map((item) => item.id)]),
      ]);
      return;
    }
    if (needsForce && !force) return;
    void run(() =>
      onApply({
        selectedItemIds: selected.map((item) => item.id),
        ...(force && { forceNoteOverwrite: true }),
      }),
    );
  };
  return (
    <section
      className="my-2 space-y-2 whitespace-normal rounded-lg border border-border bg-card p-3 text-xs leading-relaxed text-card-foreground motion-reduce:**:transition-none motion-reduce:**:active:translate-none"
      aria-label={titles[proposal.kind]}
      aria-busy={busy}
    >
      <header className="flex items-start justify-between gap-2">
        <strong>{proposal.title || titles[proposal.kind]}</strong>
        <Badge variant="secondary" role="status">
          {statuses[proposal.status]}
        </Badge>
      </header>
      <ul className="divide-y divide-border">
        {proposal.items.map((item) => {
          const selectable = candidates.includes(item);
          return (
            <li
              key={item.id}
              className="flex items-start gap-2 py-2 first:pt-0 last:pb-0"
            >
              {selectable && (
                <Checkbox
                  aria-label={item.summary}
                  className="mt-0.5"
                  disabled={locked}
                  checked={!unchecked.includes(item.id)}
                  onCheckedChange={(checked) =>
                    setUnchecked((ids) =>
                      checked
                        ? ids.filter((id) => id !== item.id)
                        : [...ids, item.id],
                    )
                  }
                />
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{item.summary}</span>
                  {item.status && item.status !== "pending" && (
                    <Badge
                      variant={
                        item.status === "failed" ? "destructive" : "outline"
                      }
                    >
                      {itemStatuses[item.status]}
                    </Badge>
                  )}
                </div>
                <ItemPreview
                  item={item}
                  conflict={editable && conflict(item)}
                />
                {item.reason && (
                  <p className="text-muted-foreground">{item.reason}</p>
                )}
                {item.error && (
                  <>
                    <p className="text-destructive">
                      {errorLabels.get(item.error) ?? item.error}
                    </p>
                    <ConflictComparison item={item} />
                  </>
                )}
                {selectable && dirtyNotes.includes(item.id) && (
                  <p role="alert" className="text-destructive">
                    此笔记有未保存的本地修改
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {(error || proposal.error) && (
        <p role="alert" className="text-destructive">
          {error || proposal.error}
        </p>
      )}
      {streaming && <p className="text-muted-foreground">回答完成后可确认</p>}
      {needsForce && !streaming && (
        <p role="alert" className="text-destructive">
          强制覆盖会用提案中的全文替换所选笔记的当前内容。
        </p>
      )}
      {(candidates.length > 0 || proposal.status === "pending") && (
        <div className="flex flex-wrap items-center gap-1">
          {needsForce && !streaming ? (
            <Button
              size="xs"
              variant="outline"
              disabled={locked}
              onClick={() => apply(true)}
            >
              强制覆盖笔记
            </Button>
          ) : (
            <Button
              size="xs"
              disabled={locked || !selected.length}
              onClick={() => apply(false)}
            >
              {selected.length === proposal.items.length
                ? "应用更改"
                : "应用所选"}
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            disabled={locked}
            onClick={() => void run(onDismiss)}
          >
            忽略
          </Button>
        </div>
      )}
    </section>
  );
}
