import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Button } from "@neoread/ui/components/button";
import { reportDiagnostic } from "../diagnostics";
import { t } from "../i18n";

pdfjs.GlobalWorkerOptions.workerSrc = workerURL;

export default function WorkbenchPDFPreview({ blob }: { blob: Blob }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [document, setDocument] = useState<pdfjs.PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [renderedPage, setRenderedPage] = useState(0);
  useEffect(() => {
    let current = true;
    let task: pdfjs.PDFDocumentLoadingTask | undefined;
    void blob
      .arrayBuffer()
      .then((data) => {
        if (!current) return;
        task = pdfjs.getDocument({
          data,
          cMapUrl: "/pdf-assets/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdf-assets/standard_fonts/",
          wasmUrl: "/pdf-assets/wasm/",
        });
        return task.promise.then((entry) => {
          if (current) setDocument(entry);
        });
      })
      .catch(() => {
        if (current) {
          setError(t("无法读取 PDF，可以导出文件。"));
          reportDiagnostic({
            event: "workbench.artifact_pdf_load_failed",
            level: "warn",
          });
        }
      });
    return () => {
      current = false;
      void task?.destroy();
    };
  }, [blob]);
  useEffect(() => {
    if (!document) return;
    let current = true;
    let rendering: pdfjs.RenderTask | undefined;
    void document
      .getPage(page)
      .then((entry) => {
        if (!current || !canvas.current) return;
        const initial = entry.getViewport({ scale: 1 });
        const viewport = entry.getViewport({
          scale: Math.min(1600 / initial.width, 2000 / initial.height, 2),
        });
        const surface = canvas.current;
        surface.width = Math.ceil(viewport.width);
        surface.height = Math.ceil(viewport.height);
        rendering = entry.render({
          canvas: surface,
          viewport,
          annotationMode: pdfjs.AnnotationMode.DISABLE,
        });
        return rendering.promise.then(() => {
          if (current) setRenderedPage(page);
        });
      })
      .catch(() => {
        if (current) {
          setError(t("无法渲染此页，可以导出 PDF。"));
          reportDiagnostic({
            event: "workbench.artifact_pdf_render_failed",
            level: "warn",
          });
        }
      });
    return () => {
      current = false;
      rendering?.cancel();
    };
  }, [document, page]);
  return (
    <div className="grid min-w-0 gap-2">
      {document && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={t("上一页")}
            disabled={page <= 1}
            onClick={() => {
              setError("");
              setPage(page - 1);
            }}
          >
            <ChevronLeft />
          </Button>
          <span>
            {page} / {document.numPages}
          </span>
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={t("下一页")}
            disabled={page >= document.numPages}
            onClick={() => {
              setError("");
              setPage(page + 1);
            }}
          >
            <ChevronRight />
          </Button>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : (
        renderedPage !== page && <p role="status">{t("正在渲染 PDF…")}</p>
      )}
      <canvas
        ref={canvas}
        hidden={!!error || renderedPage !== page}
        aria-label={t("PDF 第 {{page}} 页", { page })}
        className="h-auto max-w-full rounded-md border"
      />
    </div>
  );
}
