export type SessionProbeResult =
  | { status: "anonymous" }
  | { status: "authenticated"; email: string | null }
  | { status: "unavailable" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function interpretGetSession(
  status: number,
  body: unknown,
): SessionProbeResult {
  if (status !== 200) {
    return { status: "unavailable" };
  }
  if (body === null) {
    return { status: "anonymous" };
  }
  if (!isRecord(body)) {
    return { status: "unavailable" };
  }
  const user: unknown = body.user;
  const session: unknown = body.session;
  if (!isRecord(user) || !isRecord(session)) {
    return { status: "unavailable" };
  }
  if (!isNonEmptyString(user.id) || !isNonEmptyString(session.id)) {
    return { status: "unavailable" };
  }
  return {
    status: "authenticated",
    email: typeof user.email === "string" ? user.email : null,
  };
}
