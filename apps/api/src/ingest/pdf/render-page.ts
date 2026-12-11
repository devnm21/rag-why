import { createCanvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";

const MAX_EDGE = 1024;

export async function renderPageToPng(
  page: PDFPageProxy,
): Promise<{ png: Uint8Array; width: number; height: number }> {
  const viewport1 = page.getViewport({ scale: 1 });
  const longer = Math.max(viewport1.width, viewport1.height);
  const scale = longer > MAX_EDGE ? MAX_EDGE / longer : 1;
  const viewport = page.getViewport({ scale });

  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const canvasContext = canvas.getContext("2d");
  await page.render({ canvasContext, viewport }).promise;
  const buffer = canvas.toBuffer("image/png");
  const png = new Uint8Array(buffer);
  const width = canvas.width;
  const height = canvas.height;
  canvas.width = 0;
  canvas.height = 0;
  return { png, width, height };
}