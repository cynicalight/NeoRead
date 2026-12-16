import type { CSSProperties } from "react";
import { Headphones } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import {
  isPDFPageDecoration,
  type PDFBlock,
  type ReaderEvents,
} from "@neoread/core";
import { t } from "../i18n";

export function isSpeechParagraph(block: PDFBlock) {
  return (
    !block.image &&
    !isPDFPageDecoration(block) &&
    ![
      "formula_number",
      "display_formula",
      "inline_formula",
      "image",
      "table",
    ].includes(block.label) &&
    /[\p{L}\p{N}]/u.test(block.text)
  );
}

export function ParagraphButton({
  id,
  page,
  side,
  read,
  style,
}: {
  id: string;
  page: number;
  side: "source" | "translation";
  read: NonNullable<ReaderEvents["readParagraph"]>;
  style?: CSSProperties;
}) {
  const label = side === "source" ? t("朗读这段原文") : t("朗读这段译文");
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      className="speech-paragraph"
      style={style}
      aria-label={label}
      title={
        side === "source" ? t("从这段原文连续朗读") : t("从这段译文连续朗读")
      }
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.preventDefault()}
      onPointerUp={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        read({ side, page, blockId: id });
      }}
    >
      <Headphones className="size-3.5" />
    </Button>
  );
}
