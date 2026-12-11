import { cookies, headers } from "next/headers";
import {
  interpretGetSession,
  type SessionProbeResult,
} from "./session-probe";

export type { SessionProbeResult };

export async function getSessionProbe(): Promise<SessionProbeResult> {
  await cookies();
  const headerStore = await headers();
  const cookieHeader = headerStore.get("cookie");
  const apiInternalUrl = (
    process.env.API_INTERNAL_URL ?? "http://localhost:4000"
  ).replace(/\/+$/, "");

  try {
    const init: RequestInit = {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: cookieHeader ? { Cookie: cookieHeader } : {},
    };
    const response = await fetch(
      `${apiInternalUrl}/api/auth/get-session`,
      init,
    );
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = text;
    }
    return interpretGetSession(response.status, body);
  } catch {
    return { status: "unavailable" };
  }
}
