import type { PreparedUnit } from "../types.js";
import { parseCsvRecords } from "./csv-parse.js";

export function extractCsvUnits(source: string): PreparedUnit[] {
  const records = parseCsvRecords(source);
  if (records.length === 0) {
    return [];
  }
  const headerRecord = records[0]?.raw ?? "";
  const units: PreparedUnit[] = [];
  for (const record of records) {
    const columnsPrefix =
      record.rowNumber > 1 ? `Columns: ${headerRecord}` : undefined;
    units.push({
      sourceExcerpt: record.raw,
      extractionSource: "verbatim",
      location: { kind: "csv", rowStart: record.rowNumber, rowEnd: record.rowNumber },
      retrievalOnlyPrefix: columnsPrefix,
    });
  }
  return units;
}