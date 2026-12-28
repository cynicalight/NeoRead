import { FormulaRow } from "./FormulaRow";
import type { FootnoteGroup } from "./pdf-footnotes";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
import { blockImageURL } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { BlockActions } from "../BlockActions";
import { paragraphTools, preservedLabels } from "./paragraph-tools";
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { splitFormulaTag } from "./formulaNumbers";
import { reflowSourceParts } from "./reflow";
import {
  citationHref,
  readingLinkTokens,
  ReadingLinkNavigation,
} from "../reading-links";
import { ErrorBoundary } from "../ErrorBoundary";
import { t } from "../i18n";
import { translationDetail } from "./failure";
const FormulaFragment = lazy(() => import("./FormulaFragment"));
const Markdown = lazy(() =>
  import("../chat/MessageMarkdown").then((module) => ({
    default: module.MessageMarkdown,
  })),
);
function MessageMarkdown({
  content,
  blockId,
  onCitation,
  resizableTables,
}: {
  content: string;
  blockId?: string;
  onCitation?: (blockId: string, label: string) => void;
  resizableTables?: boolean;
}) {
  return (
    <Suspense fallback={<span>{content}</span>}>
      <ReadingLinkNavigation.Provider value={onCitation}>
        <Markdown
          content={content}
          citationBlockId={onCitation ? blockId : undefined}
          resizableTables={resizableTables}
        />
      </ReadingLinkNavigation.Provider>
    </Suspense>
  );
}

/**
 * Layout crops are rasterized with the whole page, so figures look soft once
 * shown at full width. After the lazy crop loads, a vector render at the
 * displayed device-pixel width replaces it without changing the layout.
 */
function BlockImage({
  src,
  alt,
  render,
}: {
  src: string;
  alt: string;
  render?: (width: number) => Promise<string>;
}) {
  const [sharp, setSharp] = useState<{ url: string; width: number }>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <img
      className="translation-image"
      src={sharp?.url ?? src}
      width={sharp?.width}
      alt={alt}
      loading="lazy"
      onLoad={(event) => {
        if (sharp || !render) return;
        const image = event.currentTarget;
        const width = image.naturalWidth;
        const pixels = Math.min(width, image.clientWidth || width);
        render(Math.ceil(pixels * (window.devicePixelRatio || 1)))
          .then((url) => {
            if (mounted.current) setSharp({ url, width });
          })
          .catch(() => {});
      }}
    />
  );
}

export function TranslationText({
  inlineTools = true,
  ...props
}: TranslationTextProps & {
  /**
   * Shows the paragraph's icon actions in its own corner capsule. Reading
   * panes turn this off and put them in the shared hover capsule instead.
   */
  inlineTools?: boolean;
}) {
  const tools = inlineTools
    ? paragraphTools(props.block, props.translation, {
        paused: props.paused,
        showTranslation: props.showTranslation,
        formulaOriginal: props.formulaOriginal,
        tableOriginal: props.tableOriginal,
      })
    : [];
  return (
    <ErrorBoundary
      resetKey={props.preview ?? props.translation}
      fallback={<p className="translation-warning">{t("此段无法显示")}</p>}
    >
      {tools.length > 0 && (
        <div className="translation-inline-tools">
          <BlockActions
            block={props.block}
            onAction={() => {}}
            shared={false}
            tools={tools.map((tool) => ({
              ...tool,
              run:
                tool.action === "convert"
                  ? (props.convertTable ?? props.retry)
                  : props.retry,
            }))}
          />
        </div>
      )}
      <TranslationContent {...props} />
    </ErrorBoundary>
  );
}
type TranslationTextProps = Parameters<typeof TranslationContent>[0];
type DisplayBlock = Pick<
  PDFBlock,
  "id" | "label" | "text" | "image" | "caption"
> &
  Partial<PDFBlock>;
/**
 * Formulas, references and similar blocks already show their original
 * content in place of a translation; reflowed text must not repeat them.
 */
export function showsOriginal(block: DisplayBlock) {
  const asset =
    !!block.image ||
    ["algorithm", "table", "chart", "image"].includes(block.label);
  return (
    ["display_formula", "inline_formula"].includes(block.label) ||
    preservedLabels.includes(block.label) ||
    (asset && !block.caption)
  );
}

// Extracted PDF text carries inline math as Markdown; other text stays plain.
const markdownSource = /\$|\\\(|\\\[/;
// One shown sentence: Markdown when it carries math, else text with links.
function sourceText(
  text: string,
  blockId: string,
  onCitation?: (blockId: string, label: string) => void,
): ReactNode {
  if (markdownSource.test(text))
    return (
      <>
        <MessageMarkdown
          content={text}
          blockId={blockId}
          onCitation={onCitation}
        />
        {text.match(/\s+$/)?.[0]}
      </>
    );
  if (!onCitation) return text;
  return readingLinkTokens(text).map((token, k) =>
    token.label ? (
      <a
        key={k}
        href={citationHref(blockId, token.label)}
        onClick={(event) => {
          event.preventDefault();
          onCitation(blockId, token.label!);
        }}
      >
        {token.text}
      </a>
    ) : (
      token.text
    ),
  );
}
type Footnotes = {
  groups: FootnoteGroup[];
  ranges?: ReadonlyMap<number, PDFBlock>;
  control: (
    note: PDFBlock,
    index: number,
    side: "source" | "target",
  ) => ReactNode;
  open: ReadonlySet<string>;
  toggle: (notes: PDFBlock[], expanded: boolean) => void;
};

// Keep the original sentence indices for search, selection and annotations.
function foldSentences(
  nodes: ReactNode[],
  side: "source" | "target",
  notes?: Footnotes,
) {
  if (!notes?.ranges) return nodes;
  const seen = new Set<string>();
  const result: ReactNode[] = [];
  for (let i = 0; i < nodes.length;) {
    const note = notes.ranges.get(i);
    if (!note) {
      result.push(nodes[i++]);
      continue;
    }
    const start = i++;
    while (notes.ranges.get(i) === note) i++;
    const button = !seen.has(note.id) && notes.control(note, start, side);
    seen.add(note.id);
    const expanded = notes.open.has(note.id);
    // Both source and target annotations use paragraph-relative offsets.
    // Keep every original sentence in the text stream while it is hidden.
    const Tag = side === "source" ? "span" : "div";
    result.push(
      <Tag
        key={"note-" + start}
        className="pdf-footnote"
        hidden={!expanded && !button}
        style={expanded || button ? { display: "block" } : undefined}
        data-footnote={button ? note.id : undefined}
      >
        {button}
        <Tag hidden={!expanded} className={expanded ? "block me-7" : undefined}>
          {nodes.slice(start, i)}
        </Tag>
      </Tag>,
    );
  }
  return result;
}

function renderSentence(
  text: string,
  sentence: number,
  side: "source" | "target",
  footnotes: Footnotes | undefined,
  render: (text: string) => ReactNode,
) {
  if (!footnotes) return render(text);
  const markers = footnotes.groups
    .flatMap((group) => {
      const mark = group[side];
      return mark?.sentence === sentence
        ? [{ ...mark, notes: group.notes }]
        : [];
    })
    .sort((a, b) => a.start - b.start);
  if (!markers.length) return render(text);
  const content: ReactNode[] = [];
  let offset = 0;
  for (const { start, end, label, notes } of markers) {
    const expanded = notes.every((note) => footnotes.open.has(note.id));
    content.push(
      <Fragment key={start}>
        {render(text.slice(offset, start))}
        <Button
          variant="ghost"
          className="pdf-footnote-ref"
          data-footnote={notes.find((note) => footnotes.open.has(note.id))?.id}
          data-footnote-marker={text.slice(start, end)}
          aria-label={t("脚注 {{number}}", { number: label })}
          aria-expanded={expanded}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ")
              event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            footnotes.toggle(notes, !expanded);
          }}
        >
          {label}
        </Button>
      </Fragment>,
    );
    offset = end;
  }
  if (offset < text.length)
    content.push(<Fragment key="end">{render(text.slice(offset))}</Fragment>);
  return content;
}

/** A reflowed source paragraph whose sentences hover with their translation. */
export function ReflowSource({
  block,
  translation,
  onCitation,
  footnotes,
}: {
  footnotes?: Footnotes;
  block: DisplayBlock;
  translation?: TranslationBlock;
  /** Citation and figure links preview on hover and jump on click. */
  onCitation?: (blockId: string, label: string) => void;
}) {
  const text = block.image ? block.caption || block.text : block.text;
  if (!text.trim()) return null;
  return (
    <div className="reflow-source" data-reflow-source={block.id}>
      {foldSentences(
        reflowSourceParts(text, translation).map(
          ({ text: part, display }, i) => (
            <span
              key={i}
              className="reflow-sentence"
              data-source-sentence={i}
              data-paragraph-start={
                translation?.sentences[i]?.paragraphStart || undefined
              }
              data-anchor={display ? part : undefined}
            >
              {renderSentence(display ?? part, i, "source", footnotes, (text) =>
                sourceText(text, block.id, onCitation),
              )}
            </span>
          ),
        ),
        "source",
        footnotes,
      )}
    </div>
  );
}

function TranslationContent({
  footnotes,
  block,
  translation,
  preview,
  documentId,
  paused = false,
  linked = [],
  formulaNumber,
  onCitation,
  imageURL,
  renderImage,
  imageTheme,
  source,
  showTranslation = true,
  markTranslation = false,
  formulaOriginal = false,
  tableOriginal = false,
}: {
  footnotes?: Footnotes;
  // PDF blocks and EPUB paragraphs share these fields.
  block: DisplayBlock;
  translation?: TranslationBlock;
  /** Display only: no sentence anchors for selection, annotation or AI context. */
  preview?: TranslationBlock["sentences"];
  documentId: string;
  /**
   * Explicitly requests this one block, replacing any finished translation;
   * also offered for blocks that are idle or held by a paused job.
   */
  retry: () => void;
  /** Redoes only a table's conversion, keeping its caption translation. */
  convertTable?: () => void;
  paused?: boolean;
  linked?: number[];
  formulaNumber?: string;
  onCitation?: (blockId: string, label: string) => void;
  /** EPUB images come from the publication rather than the PDF asset store. */
  imageURL?: string;
  /** Replaces the low-resolution layout crop with a render sized for display. */
  renderImage?: (blockId: string, width: number) => Promise<string>;
  imageTheme?: string;
  /** Reflowed source text, shown between the image and the translation. */
  source?: ReactNode;
  /** Reflowed source-only reading hides the translation of text blocks. */
  showTranslation?: boolean;
  /**
   * Marks only the translated sentences as the translation block, so
   * selection offsets exclude reflowed source text in the same paragraph.
   */
  markTranslation?: boolean;
  /** Shows the formula image instead of its converted LaTeX. */
  formulaOriginal?: boolean;
  /** Shows the table image instead of its converted Markdown. */
  tableOriginal?: boolean;
}) {
  const formula = ["display_formula", "inline_formula"].includes(block.label);
  const idle = translation?.status === "idle";
  const halted = paused && translation?.status === "pending";
  const asset =
    !!block.image ||
    ["algorithm", "table", "chart", "image"].includes(block.label);
  const image = block.image ? (
    <BlockImage
      key={`${block.id}:${block.image}:${imageTheme ?? ""}`}
      src={imageURL ?? blockImageURL(documentId, block.id, block.image)}
      alt={block.caption || block.text || block.label}
      render={
        imageURL || !renderImage
          ? undefined
          : (width) => renderImage(block.id, width)
      }
    />
  ) : null;
  // PDF tables convert to Markdown during translation. A captioned table's
  // record status belongs to its caption, so the conversion has its own.
  // Showing the original image leaves the conversion and its status unseen.
  const conversion =
    block.label === "table" && block.image && !(tableOriginal && image)
      ? translation?.table
      : undefined;
  const captioned = !!block.caption?.trim();
  const tableStatus = captioned ? conversion?.status : translation?.status;
  const tableError = captioned ? conversion?.error : translation?.error;
  const table = conversion?.markdown ? (
    <div className="translation-table">
      <MessageMarkdown content={conversion.markdown} resizableTables />
    </div>
  ) : (
    image
  );
  // Converting, retrying and translating are icon actions in the paragraph
  // capsule; the block shows only what is happening.
  const tableNote =
    tableStatus === "failed"
      ? tableError || t("表格识别失败")
      : tableStatus === "pending" || tableStatus === "running"
        ? paused && tableStatus === "pending"
          ? t("翻译已暂停")
          : t("表格识别中…")
        : "";
  const tableState =
    conversion && !conversion.markdown && showTranslation && tableNote ? (
      <div className="translation-table-status" role="status">
        <span>{tableNote}</span>
      </div>
    ) : null;
  const formulaFallback = image || <MessageMarkdown content={block.text} />;
  const preservedFailure =
    translation?.status === "failed" &&
    (translation.sentences.length > 0 || translation.formulaMarkdown) ? (
      <div className="translation-pending" role="status">
        <span>
          {translationDetail(translation.error) ||
            (formula ? t("公式识别失败") : t("此段翻译失败"))}
        </span>
      </div>
    ) : null;
  if (formula && formulaOriginal && image) {
    const tagged = translation?.formulaMarkdown
      ? splitFormulaTag(translation.formulaMarkdown)
      : undefined;
    return (
      <FormulaRow number={tagged?.number ?? formulaNumber}>{image}</FormulaRow>
    );
  }
  if (
    formula &&
    translation &&
    (translation.status === "complete" || preservedFailure) &&
    translation.formulaMarkdown
  ) {
    const tagged = splitFormulaTag(translation.formulaMarkdown);
    const number = tagged.number ?? formulaNumber;
    return (
      <>
        <Suspense
          fallback={<FormulaRow number={number}>{formulaFallback}</FormulaRow>}
        >
          <FormulaFragment
            content={tagged.markdown}
            fallback={formulaFallback}
            number={number}
          />
        </Suspense>
        {showTranslation && preservedFailure}
      </>
    );
  }
  if (formula)
    return (
      <div>
        <FormulaRow number={formulaNumber}>{formulaFallback}</FormulaRow>
        {showTranslation && block.image && !idle && (
          <div className="translation-formula-status" role="status">
            <span>
              {translation?.status === "failed"
                ? translation.error || t("公式识别失败")
                : halted
                  ? t("图片识别已暂停")
                  : t("公式识别中…")}
            </span>
          </div>
        )}
      </div>
    );
  const preserve =
    preservedLabels.includes(block.label) || (asset && !block.caption);
  const sentences =
    preview ??
    (translation?.status === "complete" || preservedFailure
      ? translation?.sentences
      : undefined);
  return (
    <>
      {table}
      {tableState}
      {!preserve && source}
      {!preserve && !showTranslation ? null : preserve ? (
        !asset && (
          <MessageMarkdown
            content={block.text}
            blockId={block.id}
            onCitation={onCitation}
          />
        )
      ) : sentences ? (
        <div
          className="translation-complete"
          data-preview={preview ? true : undefined}
        >
          <div
            className="translation-sentences"
            data-translation-block={markTranslation ? block.id : undefined}
          >
            {foldSentences(
              sentences.map((sentence, i) => (
                <div
                  key={i}
                  className="translation-sentence"
                  data-sentence={preview ? undefined : i}
                  data-paragraph-start={sentence.paragraphStart || undefined}
                  data-linked={(!preview && linked.includes(i)) || undefined}
                >
                  {renderSentence(
                    sentence.target,
                    i,
                    "target",
                    footnotes,
                    (content) => (
                      <MessageMarkdown
                        content={content}
                        blockId={block.id}
                        onCitation={onCitation}
                      />
                    ),
                  )}
                </div>
              )),
              "target",
              footnotes,
            )}
          </div>
          {!preview && preservedFailure}
        </div>
      ) : (
        <div className="translation-pending" role="status">
          <span>
            {translation?.status === "failed"
              ? translationDetail(translation.error) || t("此段翻译失败")
              : idle
                ? t("未翻译")
                : halted
                  ? t("翻译已暂停")
                  : t("翻译中…")}
          </span>
        </div>
      )}
    </>
  );
}
