import {
  ApiErrorEnvelopeSchema,
  DocumentDetailResponseSchema,
  DocumentListResponseSchema,
  DocumentUploadAcceptedResponseSchema,
  UploadPreflightResponseSchema,
  type DocumentSummary,
  type UploadPreflightResponse,
} from "@rag/shared";

export class DocumentApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "DocumentApiError";
    this.code = code;
    this.status = status;
  }
}

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof DocumentApiError &&
    (error.status === 401 || error.code === "UNAUTHORIZED")
  );
}

export { isUnauthorized };

async function readError(response: Response): Promise<DocumentApiError> {
  const fallbackMessage =
    response.status === 401
      ? "Authentication required"
      : `Request failed (${response.status})`;
  try {
    const body: unknown = await response.json();
    const parsed = ApiErrorEnvelopeSchema.safeParse(body);
    if (parsed.success) {
      return new DocumentApiError(
        parsed.data.error.code,
        parsed.data.error.message,
        response.status,
      );
    }
  } catch {
    // Fall through to the status-based error below.
  }
  return new DocumentApiError("UNKNOWN", fallbackMessage, response.status);
}

async function parseJson<T>(
  response: Response,
  parse: (body: unknown) => T,
): Promise<T> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DocumentApiError(
      "UNKNOWN",
      `Response could not be read (${response.status})`,
      response.status,
    );
  }
  try {
    return parse(body);
  } catch {
    throw new DocumentApiError(
      "UNKNOWN",
      "Response did not match the expected document format.",
      response.status,
    );
  }
}

async function requestJson<T>(
  path: string,
  init: RequestInit,
  expectedStatus: number,
  parse: (body: unknown) => T,
): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init });
  if (response.status !== expectedStatus) {
    throw await readError(response);
  }
  return parseJson(response, parse);
}

function withFile(file: File): FormData {
  const form = new FormData();
  form.append("file", file);
  return form;
}

export async function listDocuments(): Promise<DocumentSummary[]> {
  const data = await requestJson(
    "/api/documents",
    { method: "GET" },
    200,
    (body) => DocumentListResponseSchema.parse(body),
  );
  return data.documents;
}

export async function getDocument(id: string): Promise<DocumentSummary> {
  const data = await requestJson(
    `/api/documents/${encodeURIComponent(id)}`,
    { method: "GET" },
    200,
    (body) => DocumentDetailResponseSchema.parse(body),
  );
  return data.document;
}

export async function checkUpload(file: File): Promise<UploadPreflightResponse> {
  return requestJson(
    "/api/documents/check-upload",
    { method: "POST", body: withFile(file) },
    200,
    (body) => UploadPreflightResponseSchema.parse(body),
  );
}

export async function createDocument(file: File): Promise<DocumentSummary> {
  const data = await requestJson(
    "/api/documents",
    { method: "POST", body: withFile(file) },
    202,
    (body) => DocumentUploadAcceptedResponseSchema.parse(body),
  );
  return data.document;
}

export async function createVersion(
  documentId: string,
  file: File,
): Promise<DocumentSummary> {
  const data = await requestJson(
    `/api/documents/${encodeURIComponent(documentId)}/versions`,
    { method: "POST", body: withFile(file) },
    202,
    (body) => DocumentUploadAcceptedResponseSchema.parse(body),
  );
  return data.document;
}

export async function retryVersion(
  documentId: string,
  versionId: string,
): Promise<DocumentSummary> {
  const data = await requestJson(
    `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/retry`,
    { method: "POST" },
    202,
    (body) => DocumentUploadAcceptedResponseSchema.parse(body),
  );
  return data.document;
}

export async function deleteDocument(id: string): Promise<void> {
  const response = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (response.status !== 204) {
    throw await readError(response);
  }
}
