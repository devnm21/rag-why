import {
  AdmitTurnInputSchema,
  ApiErrorEnvelopeSchema,
  ConversationDetailResponseSchema,
  ConversationListResponseSchema,
  ConversationMutationResponseSchema,
  RetryTurnInputSchema,
  type AdmitTurnInput,
  type ConversationDetail,
  type ConversationListResponse,
  type ConversationMutationResponse,
  type RetryTurnInput,
} from "@rag/shared";

export class ConversationApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ConversationApiError";
    this.code = code;
    this.status = status;
  }
}

export function isConversationUnauthorized(error: unknown): boolean {
  return (
    error instanceof ConversationApiError &&
    (error.status === 401 || error.code === "UNAUTHORIZED")
  );
}

async function readError(response: Response): Promise<ConversationApiError> {
  const fallbackMessage =
    response.status === 401
      ? "Authentication required"
      : `Request failed (${response.status})`;
  try {
    const body: unknown = await response.json();
    const parsed = ApiErrorEnvelopeSchema.safeParse(body);
    if (parsed.success) {
      return new ConversationApiError(
        parsed.data.error.code,
        parsed.data.error.message,
        response.status,
      );
    }
  } catch {
    // Fall through to the status-based error below.
  }
  return new ConversationApiError("UNKNOWN", fallbackMessage, response.status);
}

async function parseJson<T>(
  response: Response,
  parse: (body: unknown) => T,
): Promise<T> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ConversationApiError(
      "UNKNOWN",
      `Response could not be read (${response.status})`,
      response.status,
    );
  }
  try {
    return parse(body);
  } catch {
    throw new ConversationApiError(
      "UNKNOWN",
      "Response did not match the expected conversation format.",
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

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function listConversations(): Promise<ConversationListResponse> {
  return requestJson(
    "/api/conversations",
    { method: "GET" },
    200,
    (body) => ConversationListResponseSchema.parse(body),
  );
}

export async function createConversation(
  title?: string,
): Promise<ConversationMutationResponse> {
  return requestJson(
    "/api/conversations",
    jsonInit("POST", title === undefined ? {} : { title }),
    201,
    (body) => ConversationMutationResponseSchema.parse(body),
  );
}

export async function getConversation(
  conversationId: string,
): Promise<ConversationDetail> {
  const data = await requestJson(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: "GET", cache: "no-store" },
    200,
    (body) => ConversationDetailResponseSchema.parse(body),
  );
  return data.conversation;
}

export async function patchConversation(
  conversationId: string,
  title: string,
): Promise<ConversationMutationResponse> {
  return requestJson(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    jsonInit("PATCH", { title }),
    200,
    (body) => ConversationMutationResponseSchema.parse(body),
  );
}

export async function deleteConversation(conversationId: string): Promise<void> {
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: "DELETE", credentials: "include" },
  );
  if (response.status !== 204) {
    throw await readError(response);
  }
}

/**
 * POST one new turn. Returns the streaming Response on a 2xx; a non-2xx
 * response is a JSON ApiErrorEnvelope and is thrown, never streamed from.
 * The caller owns consuming the body and must never replay this POST.
 */
export async function postMessage(
  conversationId: string,
  input: AdmitTurnInput,
): Promise<Response> {
  const validated = AdmitTurnInputSchema.parse(input);
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    { credentials: "include", ...jsonInit("POST", validated) },
  );
  if (!response.ok) {
    throw await readError(response);
  }
  return response;
}

/** POST a retry of an interrupted turn. The server loads the stored prompt. */
export async function postRetry(
  conversationId: string,
  input: RetryTurnInput,
): Promise<Response> {
  const validated = RetryTurnInputSchema.parse(input);
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/retry`,
    { credentials: "include", ...jsonInit("POST", validated) },
  );
  if (!response.ok) {
    throw await readError(response);
  }
  return response;
}
