export {
  FINAL_CANDIDATE_LIMIT,
  RRF_K,
  rankRetrievalCandidates,
  type RankedHit,
} from "./rank.js";
export {
  STANDARD_ABSTENTION_MARKDOWN,
  assertEvidenceCandidates,
  releaseAnswerDraft,
  type ConflictPairing,
  type EvidenceCandidate,
  type EvidenceFallbackReason,
  type ReleasedAnswer,
} from "./evidence-gate.js";
export { renderEvidencePrompt, renderScopedEvidencePrompt } from "./evidence-prompt.js";
export type { EvidenceHeaderSource } from "./table-evidence.js";