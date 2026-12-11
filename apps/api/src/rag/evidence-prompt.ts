import type { EvidenceCandidate } from "./evidence-gate.js";

const TAG_BREAKOUT: Array<[RegExp, string]> = [
  [/<document_excerpt/gi, "< document_excerpt"],
  [/<\/document_excerpt/gi, "< /document_excerpt"],
  [/<workspace_manifest/gi, "< workspace_manifest"],
  [/<\/workspace_manifest/gi, "< /workspace_manifest"],
];

function escapeUntrustedField(value: string): string {
  let escaped = value;
  for (const [pattern, replacement] of TAG_BREAKOUT) {
    escaped = escaped.replace(pattern, replacement);
  }
  return escaped;
}

export function renderEvidencePrompt(candidates: readonly EvidenceCandidate[]): string {
  const ordered = [...candidates].sort((a, b) => a.marker - b.marker);
  const sections: string[] = [];
  for (const candidate of ordered) {
    const manifestLine = `[${candidate.marker}] ${escapeUntrustedField(candidate.filename)} v${candidate.versionNumber} ${escapeUntrustedField(candidate.title)}`;
    sections.push(
      `<workspace_manifest>\n${manifestLine}\n</workspace_manifest>`,
      `<document_excerpt>\n${escapeUntrustedField(candidate.sourceExcerpt)}\n</document_excerpt>`,
    );
  }
  return sections.join("\n");
}

/** Omits candidates whose version is not the scoped active version for their document. */
export function renderScopedEvidencePrompt(
  candidates: readonly EvidenceCandidate[],
  activeVersionByDocument: ReadonlyMap<string, string>,
): string {
  const filtered = candidates.filter(
    (candidate) => activeVersionByDocument.get(candidate.documentId) === candidate.versionId,
  );
  return renderEvidencePrompt(filtered);
}