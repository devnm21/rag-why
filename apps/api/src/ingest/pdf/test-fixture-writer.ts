/** Minimal PDF 1.4 writer for vitest fixtures (no pdf-lib). */

export type PdfTextPlacement = {
  x: number;
  y: number;
  text: string;
};

export type PdfPageSpec = {
  texts?: PdfTextPlacement[];
  includeImage?: boolean;
};

function escapePdfString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildContentStream(spec: PdfPageSpec): string {
  const lines: string[] = ["BT", "/F1 12 Tf"];
  for (const t of spec.texts ?? []) {
    lines.push(`1 0 0 1 ${t.x} ${t.y} Tm (${escapePdfString(t.text)}) Tj`);
  }
  lines.push("ET");
  if (spec.includeImage) {
    lines.push("q", "120 0 0 80 72 500 cm", "/Im1 Do", "Q");
  }
  return lines.join("\n");
}

export function buildMinimalPdf(pages: PdfPageSpec[]): Uint8Array {
  const objects: string[] = [];
  const offsets: number[] = [];
  let catalogId = 0;
  let pagesId = 0;
  let fontId = 0;
  let imageId = 0;
  const pageObjectIds: number[] = [];
  let nextId = 1;

  const needsImage = pages.some((p) => p.includeImage);
  catalogId = nextId++;
  pagesId = nextId++;
  fontId = nextId++;
  if (needsImage) {
    imageId = nextId++;
  }
  for (let i = 0; i < pages.length; i++) {
    pageObjectIds.push(nextId++);
    pageObjectIds.push(nextId++);
  }

  const header = "%PDF-1.4\n";
  let body = header;

  const addObject = (id: number, content: string) => {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${content}\nendobj\n`;
  };

  addObject(
    fontId,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  );

  if (needsImage) {
    const hexStream = "ff0000>\n";
    addObject(
      imageId,
      `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${hexStream.length} /Filter /ASCIIHexDecode >>\nstream\n${hexStream}endstream`,
    );
  }

  let pageIdx = 0;
  for (const spec of pages) {
    const contentStream = buildContentStream(spec);
    const contentId = pageObjectIds[pageIdx * 2] ?? 0;
    const pageId = pageObjectIds[pageIdx * 2 + 1] ?? 0;
    pageIdx++;

    addObject(
      contentId,
      `<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream`,
    );

    const xobjects = needsImage ? ` /XObject << /Im1 ${imageId} 0 R >>` : "";
    addObject(
      pageId,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >>${xobjects} >> /Contents ${contentId} 0 R >>`,
    );
  }

  const kids = pageObjectIds
    .filter((_, idx) => idx % 2 === 1)
    .map((id) => `${id} 0 R`)
    .join(" ");
  addObject(pagesId, `<< /Type /Pages /Kids [ ${kids} ] /Count ${pages.length} >>`);
  addObject(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  const xrefStart = body.length;
  const totalObjects = nextId - 1;
  body += `xref\n0 ${nextId}\n`;
  body += "0000000000 65535 f \n";
  for (let id = 1; id < nextId; id++) {
    const off = offsets[id] ?? 0;
    body += `${off.toString().padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${nextId} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

export function prosePage(text: string): PdfPageSpec {
  return {
    texts: [{ x: 72, y: 700, text }],
  };
}

export function sparseImagePage(label = "scan"): PdfPageSpec {
  return {
    texts: [{ x: 72, y: 700, text: label }],
    includeImage: true,
  };
}

export function nativeTablePage(rows: string[][]): PdfPageSpec {
  const texts: PdfTextPlacement[] = [];
  let y = 700;
  const xs = [72, 200, 340];
  for (const row of rows) {
    for (let c = 0; c < row.length; c++) {
      const cell = row[c] ?? "";
      const x = xs[c] ?? 72 + c * 120;
      texts.push({ x, y, text: cell });
    }
    y -= 18;
  }
  return { texts };
}

export function mixedNativeTablePage(
  caption: string,
  rows: string[][],
  trailingProse: string,
): PdfPageSpec {
  const texts: PdfTextPlacement[] = [{ x: 72, y: 740, text: caption }];
  let y = 700;
  const xs = [72, 200, 340];
  for (const row of rows) {
    for (let c = 0; c < row.length; c++) {
      const cell = row[c] ?? "";
      texts.push({ x: xs[c] ?? 72 + c * 120, y, text: cell });
    }
    y -= 18;
  }
  texts.push({ x: 72, y: y - 18, text: trailingProse });
  return { texts };
}