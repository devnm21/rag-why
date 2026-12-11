import { describe, expect, it } from "vitest";
import { interpretGetSession } from "./session-probe";

describe("interpretGetSession", () => {
  it("treats 200 null as anonymous", () => {
    expect(interpretGetSession(200, null)).toEqual({ status: "anonymous" });
  });

  it("treats a valid user and session as authenticated with email", () => {
    expect(
      interpretGetSession(200, {
        user: { id: "user-1", email: "owner@example.com", name: "Owner" },
        session: { id: "session-1", token: "secret-token-value" },
      }),
    ).toEqual({ status: "authenticated", email: "owner@example.com" });
  });

  it("does not copy the session or token into the result", () => {
    const result = interpretGetSession(200, {
      user: { id: "user-1", email: "owner@example.com" },
      session: { id: "session-1", token: "secret-token-value" },
    });
    expect(result).not.toHaveProperty("token");
    expect(result).not.toHaveProperty("session");
    expect(JSON.stringify(result)).not.toContain("secret-token-value");
  });

  it("authenticates with null email when user email is not a string", () => {
    expect(
      interpretGetSession(200, {
        user: { id: "user-1", email: 42 },
        session: { id: "session-1", token: "secret-token-value" },
      }),
    ).toEqual({ status: "authenticated", email: null });
    expect(
      interpretGetSession(200, {
        user: { id: "user-1" },
        session: { id: "session-1" },
      }),
    ).toEqual({ status: "authenticated", email: null });
  });

  it("treats an empty object as unavailable", () => {
    expect(interpretGetSession(200, {})).toEqual({ status: "unavailable" });
  });

  it("treats HTTP 500 as unavailable", () => {
    expect(interpretGetSession(500, null)).toEqual({
      status: "unavailable",
    });
    expect(
      interpretGetSession(500, {
        user: { id: "user-1", email: "owner@example.com" },
        session: { id: "session-1" },
      }),
    ).toEqual({ status: "unavailable" });
  });

  it("treats HTTP 401 as unavailable, not anonymous", () => {
    expect(interpretGetSession(401, null)).toEqual({
      status: "unavailable",
    });
  });

  it("treats invalid JSON text as unavailable", () => {
    expect(interpretGetSession(200, "<html>not json</html>")).toEqual({
      status: "unavailable",
    });
    expect(interpretGetSession(200, "null")).toEqual({
      status: "unavailable",
    });
  });

  it("treats missing or empty ids as unavailable", () => {
    expect(
      interpretGetSession(200, {
        user: { email: "owner@example.com" },
        session: { id: "session-1" },
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      interpretGetSession(200, {
        user: { id: "", email: "owner@example.com" },
        session: { id: "session-1" },
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      interpretGetSession(200, {
        user: { id: "user-1", email: "owner@example.com" },
        session: { id: "" },
      }),
    ).toEqual({ status: "unavailable" });
  });
});
