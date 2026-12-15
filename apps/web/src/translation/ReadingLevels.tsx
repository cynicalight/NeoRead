import { useMemo, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Quote,
  Sparkles,
  Square,
  TriangleAlert,
} from "lucide-react";
import type { ReadingLevel, ReadingLevelParagraph } from "@neoread/api";
import type { TranslationBlock } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
  PopoverDescription,
} from "@neoread/ui/components/popover";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { sourceText } from "./TranslationText";
import { t } from "../i18n";
import { localExtract, quoteTranslation, type Detail } from "./reading-levels";
import type { useReadingLevels } from "./useReadingLevels";
import "./reading-levels.css";

export function ReadingLevels({
  levels,
}: {
  levels: ReturnType<typeof useReadingLevels>;
}) {
  const [open, setOpen] = useState(false);
  const { detail, paragraphs, remaining, busy, error } = levels;
  const labels = {
    full: t("全文"),
    brief: t("简述"),
    key: t("关键句"),
    point: t("要点"),
    topic: t("主题"),
  };
  const count = paragraphs.size - remaining;
  const generating = busy === "generating";
  return (
    <div className="reading-levels">
      <ToggleGroup
        aria-label={t("分层阅读")}
        value={[detail]}
        spacing={0}
        size="sm"
        onValueChange={(values) => {
          const next = values[0] as Detail | undefined;
          if (next) levels.change(next);
        }}
      >
        {(Object.keys(labels) as Detail[]).map((value, i) => (
          <ToggleGroupItem key={value} value={value} title={labels[value]}>
            <span className="level-density" aria-hidden>
              {[0, 1, 2, 3, 4].slice(i).map((n) => (
                <i key={n} />
              ))}
            </span>
            {labels[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {(paragraphs.size > 0 || generating) && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                size="xs"
                variant="ghost"
                className="level-ai"
                aria-label={t("AI 提炼")}
              />
            }
          >
            {generating ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" />
            ) : error ? (
              <TriangleAlert />
            ) : !remaining ? (
              <Check />
            ) : (
              <Sparkles />
            )}
            <span>
              {generating && paragraphs.size
                ? count + "/" + paragraphs.size
                : t("AI 提炼")}
            </span>
          </PopoverTrigger>
          <PopoverContent
            side="top"
            sideOffset={12}
            className="p-4"
            align="end"
          >
            <PopoverTitle>
              {t("AI 提炼")} ·{" "}
              {t("{{count}} / {{total}} 段", { count, total: paragraphs.size })}
            </PopoverTitle>
            <PopoverDescription>
              {remaining
                ? t(
                    "本地摘录可离线阅读。开始后会分批将正文发送给已配置的文字模型，提炼要点并标出依据。",
                  )
                : t("所有段落均已提炼，可随时展开核对原句")}
            </PopoverDescription>
            {!!error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {generating ? (
              <Button size="sm" variant="outline" onClick={levels.stop}>
                <Square />
                {t("停止提炼")}
              </Button>
            ) : (
              !!remaining && (
                <Button
                  size="sm"
                  disabled={!!busy}
                  onClick={() => {
                    setOpen(false);
                    void levels.generate();
                  }}
                >
                  <Sparkles />
                  {count ? t("继续提炼") : t("开始提炼")}
                </Button>
              )
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

export function FoldedParagraph({
  paragraph,
  detail,
  ai,
  translation,
  onCitation,
  children,
}: {
  paragraph: ReadingLevelParagraph;
  detail: Detail;
  ai?: ReadingLevel;
  translation?: TranslationBlock;
  onCitation: (blockId: string, label: string) => void;
  children: ReactNode;
}) {
  const [view, setView] = useState<"closed" | "quotes" | "full">("closed");
  const { evidence, topic, takeaway } = useMemo(
    () => ai ?? localExtract(paragraph.sentences),
    [ai, paragraph],
  );
  const renderQuote = (value: string) =>
    sourceText(value, paragraph.blockId, onCitation);
  const expanded = view === "full";
  const brief = detail === "brief";
  const roles = {
    background: t("背景"),
    question: t("研究问题"),
    method: t("方法"),
    result: t("结果"),
    limitation: t("局限"),
    other: "",
  };
  const label = expanded ? t("收起此段") : t("展开此段");
  const quotes = (
    <div className="level-quotes">
      {evidence.map((quote, index) => {
        const target = quoteTranslation(quote, translation);
        return (
          <div key={index}>
            <div className="reflow-source">{renderQuote(quote)}</div>
            {target && (
              <div className="level-target">{renderQuote(target)}</div>
            )}
          </div>
        );
      })}
    </div>
  );
  return (
    <div
      className="level-paragraph"
      data-open={expanded || undefined}
      data-detail={detail}
      data-ai={(ai && !brief) || undefined}
      onClick={(event) => {
        if (expanded) return;
        event.stopPropagation();
        if (
          (event.target as Element).closest("button,a,[data-slot=button]") ||
          window.getSelection()?.toString().trim()
        )
          return;
        setView("full");
      }}
    >
      <div className="level-heading">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          aria-expanded={expanded}
          title={label}
          onClick={() => setView(expanded ? "closed" : "full")}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </Button>
        {expanded ? (
          <span>{t("全文")}</span>
        ) : ai && !brief ? (
          <span className="level-role">
            <Sparkles size={12} />
            {["AI", roles[ai.role]].filter(Boolean).join(" · ")}
          </span>
        ) : (
          <span className="sr-only">
            {brief ? t("原句摘录") : t("本地摘录")}
          </span>
        )}
        {!brief && !expanded && (
          <Button
            variant="ghost"
            size="xs"
            className="level-evidence"
            aria-expanded={view === "quotes"}
            title={view === "quotes" ? t("收起原句") : t("看原句")}
            aria-label={view === "quotes" ? t("收起原句") : t("看原句")}
            onClick={() => setView(view === "quotes" ? "closed" : "quotes")}
          >
            <Quote />
            {evidence.length}
          </Button>
        )}
      </div>
      {expanded ? (
        children
      ) : brief ? (
        quotes
      ) : (
        <>
          <div className="level-takeaway">
            {detail === "topic"
              ? topic
              : ai
                ? sourceText(takeaway, paragraph.blockId)
                : renderQuote(
                    quoteTranslation(takeaway, translation) || takeaway,
                  )}
          </div>
          {detail === "key" && ai?.reason && (
            <div className="level-reason">
              {sourceText(ai.reason, paragraph.blockId)}
            </div>
          )}
          {detail === "key" && !ai && evidence.length > 1 && (
            <div className="level-reason">
              {renderQuote(
                evidence
                  .filter((s) => s !== takeaway)
                  .map((s) => quoteTranslation(s, translation) || s)
                  .join(" "),
              )}
            </div>
          )}
          {view === "quotes" && quotes}
        </>
      )}
    </div>
  );
}
