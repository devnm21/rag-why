import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertNever } from "@rag/shared";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { ExtractionFailedError } from "../errors.js";
import type { PreparedUnit, VisionExtractor } from "../types.js";
import { clusterTextLines, linesToPageText } from "./reading-order.js";
import { detectPageTreatment, segmentsOutsideNativeTable } from "./page-treatment.js";
import { renderPageToPng } from "./render-page.js";
import { parseVisionMarkdownTable, parsedTableToRowUnits } from "./vision-table.js";

const IMAGE_OP_IDS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintXObject,
]);

const require = createRequire(fileURLToPath(import.meta.url));
const pdfjsPackageJson = require.resolve("pdfjs-dist/package.json");
const standardFontDataUrl = `${path.join(path.dirname(pdfjsPackageJson), "standard_fonts")}${path.sep}`;

export async function extractPdfUnits(
  bytes: Uint8Array,
  vision: VisionExtractor | undefined,
): Promise<{ units: PreparedUnit[]; pageCount: number }> {
  let pdf;
  try {
    const loadingTask = getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      standardFontDataUrl,
    });
    pdf = await loadingTask.promise;
  } catch {
    throw new ExtractionFailedError("pdf_unreadable", false, null, "Could not read PDF bytes");
  }

  try {
    const pageCount = pdf.numPages;
    const units: PreparedUnit[] = [];
    let inheritedHeader: readonly string[] | null = null;
    let renderInFlight = false;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const items = textContent.items
          .filter((item) => "str" in item && typeof item.str === "string")
          .map((item) => {
            const textItem = item as { str: string; transform: number[] };
            return { str: textItem.str, transform: textItem.transform };
          });
        const operatorList = await page.getOperatorList();
        const hasImageOp = operatorList.fnArray.some((fn) => IMAGE_OP_IDS.has(fn));

        const treatment = detectPageTreatment(items, hasImageOp);

        switch (treatment.kind) {
          case "prose": {
            inheritedHeader = null;
            const text = treatment.text;
            if (text.trim().length > 0) {
              units.push({
                sourceExcerpt: text,
                extractionSource: "verbatim",
                location: { kind: "pdf", pageStart: pageNumber, pageEnd: pageNumber },
              });
            }
            break;
          }
          case "sparse_image":
          case "table_structure": {
            if (!vision) {
              throw new ExtractionFailedError(
                "vision_required_failed",
                false,
                pageNumber,
                "Vision callback required for page treatment",
              );
            }
            if (renderInFlight) {
              throw new ExtractionFailedError(
                "vision_required_failed",
                true,
                pageNumber,
                "Overlapping page render",
              );
            }
            renderInFlight = true;
            let visionResult;
            try {
              const { png, width, height } = await renderPageToPng(page);
              try {
                visionResult = await vision({
                  pageNumber,
                  reason: treatment.kind,
                  png,
                  width,
                  height,
                  inheritedHeaderCells: inheritedHeader,
                });
              } catch {
                throw new ExtractionFailedError(
                  "vision_required_failed",
                  true,
                  pageNumber,
                  "Vision callback failed",
                );
              }
            } finally {
              renderInFlight = false;
            }

            if (treatment.kind === "sparse_image") {
              inheritedHeader = null;
              const md = visionResult.markdown.trim();
              if (md.length === 0) {
                throw new ExtractionFailedError(
                  "invalid_vision_output",
                  true,
                  pageNumber,
                  "Vision returned empty markdown",
                );
              }
              units.push({
                sourceExcerpt: md,
                extractionSource: "vision_extracted",
                location: { kind: "pdf", pageStart: pageNumber, pageEnd: pageNumber },
              });
            } else {
              const pageLines = clusterTextLines(items);
              const outsideTable = segmentsOutsideNativeTable(pageLines);
              const pdfLocation = {
                kind: "pdf" as const,
                pageStart: pageNumber,
                pageEnd: pageNumber,
              };

              const pushProseSegment = (lines: string[]) => {
                if (lines.length === 0) {
                  return;
                }
                const text = lines.join("\n");
                if (text.trim().length > 0) {
                  units.push({
                    sourceExcerpt: text,
                    extractionSource: "verbatim",
                    location: pdfLocation,
                  });
                }
              };

              const pushNativePageFallback = (cause?: ExtractionFailedError): void => {
                const fallbackProse = linesToPageText(pageLines).trim();
                if (fallbackProse.length === 0) {
                  if (cause) {
                    throw cause;
                  }
                  throw new ExtractionFailedError(
                    "invalid_vision_output",
                    true,
                    pageNumber,
                    "Vision table output was invalid and page had no native text",
                  );
                }
                inheritedHeader = null;
                units.push({
                  sourceExcerpt: linesToPageText(pageLines),
                  extractionSource: "verbatim",
                  location: pdfLocation,
                });
              };

              if (visionResult.markdown.trim().toUpperCase() === "NO_TABLE") {
                pushNativePageFallback();
              } else {
                const normalizeHeader = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
                const inheritedHeaderText = normalizeHeader(inheritedHeader?.join(" ") ?? "");
                const inheritedHeaderSeenOnPage = pageLines.some((line) =>
                  normalizeHeader(line.items.map((item) => item.text).join(" ")) === inheritedHeaderText,
                );
                try {
                  const parsed = parseVisionMarkdownTable(
                    visionResult.markdown,
                    inheritedHeader,
                    pageNumber,
                    inheritedHeaderSeenOnPage,
                  );
                  pushProseSegment(outsideTable?.leadingProse ?? []);
                  units.push(...parsedTableToRowUnits(parsed, pageNumber));
                  inheritedHeader = parsed.localHeaderCells ?? inheritedHeader;
                  pushProseSegment(outsideTable?.trailingProse ?? []);
                } catch (error) {
                  if (
                    error instanceof ExtractionFailedError &&
                    error.classification === "invalid_vision_output"
                  ) {
                    pushNativePageFallback(error);
                  } else {
                    throw error;
                  }
                }
              }
            }
            break;
          }
          default:
            assertNever(treatment);
        }
      } finally {
        if (typeof page.cleanup === "function") {
          page.cleanup();
        }
      }
    }

    return { units, pageCount };
  } finally {
    if (pdf && typeof pdf.destroy === "function") {
      await pdf.destroy();
    }
  }
}
