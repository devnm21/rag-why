import { describe, expect, it } from "vitest";
import { decideRoute, type AuthRoutePath, type SessionStatus } from "./routing";

const PATHS: AuthRoutePath[] = ["/", "/sign-in", "/sign-up", "/workspace"];
const STATUSES: SessionStatus[] = [
  "authenticated",
  "anonymous",
  "unavailable",
];

describe("decideRoute", () => {
  it.each(PATHS)("unauthenticated service failure never redirects for %s", (path) => {
    expect(decideRoute(path, "unavailable")).toEqual({
      kind: "session-failure",
    });
  });

  it("authenticated: redirects auth entry points to workspace and renders workspace", () => {
    expect(decideRoute("/", "authenticated")).toEqual({
      kind: "redirect",
      to: "/workspace",
    });
    expect(decideRoute("/sign-in", "authenticated")).toEqual({
      kind: "redirect",
      to: "/workspace",
    });
    expect(decideRoute("/sign-up", "authenticated")).toEqual({
      kind: "redirect",
      to: "/workspace",
    });
    expect(decideRoute("/workspace", "authenticated")).toEqual({
      kind: "render",
    });
  });

  it("anonymous: redirects entry and workspace to sign-in and renders auth forms", () => {
    expect(decideRoute("/", "anonymous")).toEqual({
      kind: "redirect",
      to: "/sign-in",
    });
    expect(decideRoute("/sign-in", "anonymous")).toEqual({ kind: "render" });
    expect(decideRoute("/sign-up", "anonymous")).toEqual({ kind: "render" });
    expect(decideRoute("/workspace", "anonymous")).toEqual({
      kind: "redirect",
      to: "/sign-in",
    });
  });

  it("covers every path across the three session states", () => {
    for (const path of PATHS) {
      for (const status of STATUSES) {
        const decision = decideRoute(path, status);
        expect(["redirect", "render", "session-failure"]).toContain(
          decision.kind,
        );
        if (decision.kind === "redirect") {
          expect(["/sign-in", "/workspace"]).toContain(decision.to);
        }
      }
    }
  });
});
