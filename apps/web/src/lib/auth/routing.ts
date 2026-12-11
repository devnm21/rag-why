import type { SessionProbeResult } from "./session-probe";

export type SessionStatus = SessionProbeResult["status"];
export type AuthRoutePath = "/" | "/sign-in" | "/sign-up" | "/workspace";

export type RouteDecision =
  | { kind: "redirect"; to: "/sign-in" | "/workspace" }
  | { kind: "render" }
  | { kind: "session-failure" };

export function decideRoute(
  path: AuthRoutePath,
  status: SessionStatus,
): RouteDecision {
  if (status === "unavailable") {
    return { kind: "session-failure" };
  }
  if (status === "authenticated") {
    return path === "/workspace"
      ? { kind: "render" }
      : { kind: "redirect", to: "/workspace" };
  }
  return path === "/sign-in" || path === "/sign-up"
    ? { kind: "render" }
    : { kind: "redirect", to: "/sign-in" };
}
