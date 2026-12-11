export type ExtractionFailureClassification =
  | "vision_required_failed"
  | "invalid_vision_output"
  | "unsupported_format"
  | "pdf_unreadable";

export class ExtractionFailedError extends Error {
  readonly classification: ExtractionFailureClassification;
  readonly retryable: boolean;
  readonly pageNumber: number | null;

  constructor(
    classification: ExtractionFailureClassification,
    retryable: boolean,
    pageNumber: number | null,
    message: string,
  ) {
    super(message);
    this.name = "ExtractionFailedError";
    this.classification = classification;
    this.retryable = retryable;
    this.pageNumber = pageNumber;
  }
}