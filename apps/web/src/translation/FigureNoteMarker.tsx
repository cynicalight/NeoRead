import {
  figureNoteAttribute,
  figureNoteTarget,
  type FigureNoteEvents,
} from "../readers/figure-notes";
import { t } from "../i18n";

/** React counterpart of `createFigureNoteMarker` for reflowed and translated rows. */
export function FigureNoteMarker({
  ids,
  events,
}: {
  /** Space-separated annotation IDs, a stable prop for memoized rows. */
  ids: string;
  events: FigureNoteEvents;
}) {
  return (
    <button
      type="button"
      className="figure-note-marker"
      data-block-action="annotation"
      {...{ [figureNoteAttribute]: ids }}
      aria-label={t("查看批注")}
      title={t("查看批注")}
      onPointerEnter={(event) =>
        events.hover?.(figureNoteTarget(event.currentTarget))
      }
      onPointerLeave={() => events.hover?.(null)}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        events.hover?.(null);
        events.select?.(figureNoteTarget(event.currentTarget));
      }}
    />
  );
}
