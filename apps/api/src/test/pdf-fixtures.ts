import { encryptPdfBuffer } from "./pdf-encrypt.js";

function buildPdf(objectBodies: string[]): Buffer {
  const chunks: string[] = ["%PDF-1.4\n"];
  const objectOffsets: number[] = [];
  for (const obj of objectBodies) {
    objectOffsets.push(Buffer.byteLength(chunks.join("")));
    chunks.push(`${obj}\n`);
  }
  const xrefAt = Buffer.byteLength(chunks.join(""));
  const size = objectBodies.length + 1;
  chunks.push(`xref\n0 ${size}\n`);
  chunks.push("0000000000 65535 f \n");
  for (const off of objectOffsets) {
    chunks.push(`${String(off).padStart(10, "0")} 00000 n \n`);
  }
  chunks.push(`trailer<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`);
  return Buffer.from(chunks.join(""), "utf8");
}

export function minimalPdfBuffer(label = "test"): Buffer {
  const stream = `% ${label}`;
  return buildPdf([
    "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj",
    "2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj",
    "3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>endobj",
    `4 0 obj<< /Length ${Buffer.byteLength(stream)} >>stream\n${stream}\nendstream\nendobj`,
  ]);
}

export function corruptPdfBuffer(): Buffer {
  return Buffer.from("%PDF-1.4\nthis is not a valid pdf object graph\n%%EOF", "utf8");
}

export function encryptedPdfBuffer(): Buffer {
  const label = "% locked";
  const plain = buildPdf([
    "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj",
    "2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj",
    "3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>endobj",
    `4 0 obj<< /Length ${Buffer.byteLength(label)} >>stream\n${label}\nendstream\nendobj`,
  ]);
  return encryptPdfBuffer(plain.toString("binary"));
}

export function multiPagePdfBuffer(pages: number): Buffer {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`);
  const bodies = [
    "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj",
    `2 0 obj<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>endobj`,
    ...Array.from({ length: pages }, (_, i) =>
      `${i + 3} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>endobj`,
    ),
  ];
  return buildPdf(bodies);
}