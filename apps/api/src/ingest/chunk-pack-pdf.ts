import type { ChunkingOptions, IngestChunk, PreparedUnit } from "./types.js";
import { packPreparedUnits } from "./chunk-pack.js";

/** PDF evidence must not span pages; pack each page independently. */
export function packPdfUnits(
  units: PreparedUnit[],
  options: ChunkingOptions,
  filename: string | null,
): IngestChunk[] {
  const byPage = new Map<number, PreparedUnit[]>();
  for (const unit of units) {
    if (unit.location.kind !== "pdf") {
      continue;
    }
    const page = unit.location.pageStart;
    const list = byPage.get(page) ?? [];
    list.push(unit);
    byPage.set(page, list);
  }

  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const chunks: IngestChunk[] = [];
  for (const page of pages) {
    const pageChunks = packPreparedUnits(byPage.get(page) ?? [], options, filename);
    for (const chunk of pageChunks) {
      chunks.push({ ...chunk, chunkIndex: chunks.length });
    }
  }
  return chunks;
}