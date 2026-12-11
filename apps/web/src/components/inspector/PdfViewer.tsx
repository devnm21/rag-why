"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import {
  getCitationHighlightBounds,
  type QuoteBounds,
  type TextLayerItem,
} from "../../lib/inspector/match.js";
import { classifyPdfLoadError } from "../../lib/inspector/state.js";

// Packaged worker via the bundler (no CDN, no copied files under public/).
// react-pdf is not used: no react-pdf release reuses the pinned pdfjs 4.10.38.
GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

export type PdfViewerProps = {
  /** Same-origin exact-version file URL (no page hash needed by pdf.js). */
  url: string;
  versionId: string;
  /** First cited page. The viewer opens here when it exists in the file. */
  citedPage: number;
  /** Last cited page. Highlighting runs only inside citedPage..citedPageEnd. */
  citedPageEnd: number;
  verbatimQuote: string;
  extractionSource: "verbatim" | "vision_extracted";
  onExactSourceMissing?: ((versionId: string) => void) | undefined;
};

type ViewerStatus = "loading" | "ready" | "preview-unavailable" | "exact-missing";

type CssRect = { left: number; top: number; width: number; height: number };

export function PdfViewer({
  url,
  versionId,
  citedPage,
  citedPageEnd,
  verbatimQuote,
  extractionSource,
  onExactSourceMissing,
}: PdfViewerProps) {
  const measureRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const [status, setStatus] = useState<ViewerStatus>("loading");
  const [numPages, setNumPages] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(citedPage);
  const [highlights, setHighlights] = useState<CssRect[]>([]);
  const [pageWidth, setPageWidth] = useState(0);
  const missingNotifiedRef = useRef<string | null>(null);

  // Reset to the cited page whenever the selected exact version changes.
  useEffect(() => {
    setCurrentPage(citedPage);
    setStatus("loading");
    setNumPages(null);
    setHighlights([]);
    missingNotifiedRef.current = null;
  }, [versionId, citedPage]);

  // Measure the viewer section (not the shrink-wrapped canvas wrapper) so
  // the page fits its container without forcing horizontal overflow at 320px.
  // 26px accounts for the section's 12px padding + 1px border on both sides.
  useEffect(() => {
    const el = measureRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = (): void => setPageWidth(Math.max(0, el.clientWidth - 26));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Load the document by URL with range reads; never fetch it as a blob and
  // never prefetch the whole file (disableAutoFetch + disableStream, which
  // pdf.js requires alongside disableAutoFetch). Range reads stay enabled.
  useEffect(() => {
    let cancelled = false;
    const generation = { current: true };
    const loadingTask = getDocument({
      url,
      withCredentials: true,
      isEvalSupported: false,
      disableAutoFetch: true,
      disableStream: true,
    });
    loadingTask.promise
      .then((doc) => {
        if (cancelled || !generation.current) {
          void doc.destroy();
          return;
        }
        docRef.current = doc;
        // Cited page outside the real document is not silently remapped.
        if (citedPage < 1 || citedPage > doc.numPages) {
          setStatus("preview-unavailable");
          return;
        }
        setNumPages(doc.numPages);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || !generation.current) return;
        if (classifyPdfLoadError(error) === "exact-missing") {
          setStatus("exact-missing");
          if (missingNotifiedRef.current !== versionId) {
            missingNotifiedRef.current = versionId;
            onExactSourceMissing?.(versionId);
          }
        } else {
          setStatus("preview-unavailable");
        }
      });
    return () => {
      cancelled = true;
      generation.current = false;
      docRef.current = null;
      void loadingTask.destroy();
    };
    // onExactSourceMissing identity is parent-controlled; versionId/url drive loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, versionId, citedPage]);

  // Render the current page and (only for a unique verbatim match) highlight.
  useEffect(() => {
    if (status !== "ready") return;
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async (): Promise<void> => {
      try {
        const page = await doc.getPage(currentPage);
        if (cancelled) return;
        const containerWidth =
          pageWidth > 0 ? pageWidth : Math.max(0, (measureRef.current?.clientWidth ?? 0) - 26);
        const baseViewport = page.getViewport({ scale: 1 });
        const cssScale = containerWidth > 0 ? containerWidth / baseViewport.width : 1;
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const viewport = page.getViewport({ scale: cssScale });
        const renderViewport = page.getViewport({ scale: cssScale * dpr });
        canvas.width = Math.floor(renderViewport.width);
        canvas.height = Math.floor(renderViewport.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Canvas 2D context unavailable");
        renderTask = page.render({ canvasContext: context, viewport: renderViewport });
        await renderTask.promise;
        if (cancelled) return;

        let rects: CssRect[] = [];
        const onCitedPage = currentPage >= citedPage && currentPage <= citedPageEnd;
        if (extractionSource === "verbatim" && onCitedPage) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const items: TextLayerItem[] = [];
          for (const item of textContent.items) {
            if (!("str" in item) || typeof item.str !== "string") continue;
            const rawTransform: unknown = item.transform;
            items.push({
              str: item.str,
              transform: Array.isArray(rawTransform)
                ? rawTransform.map((v: unknown) => Number(v))
                : undefined,
              width: item.width,
              height: item.height,
              hasEOL: item.hasEOL,
              dir: item.dir,
            });
          }
          const bounds: QuoteBounds[] = getCitationHighlightBounds(
            {
              location: { kind: "pdf", pageStart: citedPage, pageEnd: citedPage },
              extractionSource,
              verbatimQuote,
            },
            items,
          );
          rects = bounds.map((b) => {
            const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([
              b.x,
              b.y,
              b.x + b.width,
              b.y + b.height,
            ]);
            return {
              left: Math.min(x1 ?? 0, x2 ?? 0),
              top: Math.min(y1 ?? 0, y2 ?? 0),
              width: Math.abs((x2 ?? 0) - (x1 ?? 0)),
              height: Math.abs((y2 ?? 0) - (y1 ?? 0)),
            };
          });
        }
        if (!cancelled) setHighlights(rects);
      } catch {
        if (!cancelled) {
          setHighlights([]);
          setStatus("preview-unavailable");
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [status, currentPage, pageWidth, citedPage, citedPageEnd, verbatimQuote, extractionSource]);

  const canPrev = numPages !== null && currentPage > 1;
  const canNext = numPages !== null && currentPage < numPages;

  return (
    <section ref={measureRef} aria-label="PDF preview" className="inspector-viewer">
      <div className="inspector-viewer-controls">
        <button
          type="button"
          className="inspector-viewer-button"
          aria-label="Previous page"
          disabled={!canPrev}
          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
        >
          <ChevronLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>
        <span className="inspector-page-readout">
          {status === "ready" && numPages !== null
            ? `page ${currentPage} of ${numPages}`
            : status === "loading"
              ? "Loading page"
              : ""}
        </span>
        <button
          type="button"
          className="inspector-viewer-button"
          aria-label="Next page"
          disabled={!canNext}
          onClick={() => setCurrentPage((p) => (numPages === null ? p : Math.min(numPages, p + 1)))}
        >
          <ChevronRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      {status === "loading" ? (
        <p className="inspector-viewer-status" aria-live="polite">
          Loading page
        </p>
      ) : null}

      {status === "preview-unavailable" ? (
        <div className="inspector-preview-unavailable" aria-live="polite">
          <p className="inspector-preview-title">Preview unavailable</p>
          <p className="inspector-preview-body">
            The PDF preview couldn&apos;t load. The excerpt above is the verified evidence for this
            citation.
          </p>
        </div>
      ) : null}

      {status === "exact-missing" ? (
        <p className="inspector-viewer-status" aria-live="polite">
          This exact source version is unavailable.
        </p>
      ) : null}

      {status === "ready" ? (
        <div className="inspector-canvas-wrap">
          <canvas ref={canvasRef} className="inspector-canvas" aria-hidden="true" />
          {highlights.map((rect, index) => (
            <span
              key={index}
              className="inspector-highlight"
              style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
