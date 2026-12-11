export type CsvRecord = {
  rowNumber: number;
  raw: string;
};

/** RFC-style CSV rows; quoted fields may contain newlines. Row numbers are 1-based logical records. */
export function parseCsvRecords(source: string): CsvRecord[] {
  if (source.length === 0) {
    return [];
  }

  const records: CsvRecord[] = [];
  let rowNumber = 0;
  let recordStart = 0;
  let i = 0;
  let inQuotes = false;

  while (i < source.length) {
    const ch = source[i] ?? "";

    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          i += 2;
          continue;
        }
        inQuotes = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }

    if (ch === "\n") {
      rowNumber++;
      records.push({ rowNumber, raw: source.slice(recordStart, i) });
      recordStart = i + 1;
      if (recordStart < source.length && source[recordStart] === "\r") {
        recordStart++;
        i++;
      }
      i++;
      continue;
    }

    if (ch === "\r") {
      rowNumber++;
      records.push({ rowNumber, raw: source.slice(recordStart, i) });
      recordStart = i + 1;
      if (source[recordStart] === "\n") {
        recordStart++;
        i++;
      }
      i++;
      continue;
    }

    i++;
  }

  const tail = source.slice(recordStart);
  if (tail.length > 0) {
    rowNumber++;
    records.push({ rowNumber, raw: tail });
  }

  return records;
}

/** Decode one RFC-style CSV record (no record separators). */
export function decodeCsvFields(record: string): string[] {
  const fields: string[] = [];
  let current = "";
  let i = 0;
  let inQuotes = false;

  while (i < record.length) {
    const ch = record[i] ?? "";

    if (inQuotes) {
      if (ch === '"') {
        if (record[i + 1] === '"') {
          current += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === ",") {
      fields.push(current);
      current = "";
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  fields.push(current);
  return fields;
}