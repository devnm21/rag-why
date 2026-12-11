export type ByteRangePlan =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

export function planByteRange(rangeHeader: string | undefined, size: number): ByteRangePlan {
  if (!rangeHeader || size === 0) {
    return { kind: "full" };
  }
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return { kind: "full" };
  }
  const spec = trimmed.slice(6).trim();
  if (spec.includes(",")) {
    return { kind: "full" };
  }
  return parseSingleRange(spec, size);
}

function parseSingleRange(spec: string, size: number): ByteRangePlan {
  const suffix = spec.match(/^-(\d+)$/);
  if (suffix) {
    const n = Number(suffix[1]);
    if (!Number.isFinite(n) || n <= 0) {
      return { kind: "unsatisfiable" };
    }
    const length = Math.min(n, size);
    if (length === 0) {
      return { kind: "unsatisfiable" };
    }
    return { kind: "partial", start: size - length, end: size - 1 };
  }

  const open = spec.match(/^(\d+)-$/);
  if (open) {
    const start = Number(open[1]);
    if (!Number.isFinite(start) || start >= size) {
      return { kind: "unsatisfiable" };
    }
    return { kind: "partial", start, end: size - 1 };
  }

  const closed = spec.match(/^(\d+)-(\d+)$/);
  if (!closed) {
    return { kind: "full" };
  }
  const start = Number(closed[1]);
  const end = Number(closed[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    return { kind: "unsatisfiable" };
  }
  if (start >= size) {
    return { kind: "unsatisfiable" };
  }
  return { kind: "partial", start, end: Math.min(end, size - 1) };
}