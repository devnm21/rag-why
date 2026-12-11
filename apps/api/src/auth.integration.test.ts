import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documents } from "./db/domain-schema.js";
import {
  createIntegrationTestContext,
  TEST_ORIGIN,
  type IntegrationTestContext,
} from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 60_000);

afterAll(async () => {
  await ctx.dispose();
}, 60_000);

async function signUp(agent: request.Agent, email: string, password = "password123456"): Promise<void> {
  const res = await agent
    .post("/api/auth/sign-up/email")
    .set("Origin", TEST_ORIGIN)
    .send({ email, password, name: "Test User" });
  expect(res.status).toBeGreaterThanOrEqual(200);
  expect(res.status).toBeLessThan(300);
}

function sessionCookieValue(setCookieHeader: string[] | string | undefined): string {
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const sessionPair = headers
    .map((header) => header.split(";")[0]?.trim())
    .find((pair) => pair?.includes("session_token=") || pair?.includes("better-auth.session_token="));
  expect(sessionPair).toBeTruthy();
  return sessionPair ?? "";
}

describe("Better Auth integration", () => {
  it("GET /api/health stays public", async () => {
    const res = await request(ctx.app).get("/api/health");
    expect(res.status).toBe(200);
  });

  it("requires auth for protected test route", async () => {
    const res = await request(ctx.app).get(`/api/test/documents/${randomUUID()}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("runs signup, session, tenant scoping, sign-out, and cookie invalidation", async () => {
    const emailA = `${randomUUID()}@example.com`;
    const emailB = `${randomUUID()}@example.com`;
    const password = "password123456";

    const agentA = request.agent(ctx.app);
    const signUpA = await agentA
      .post("/api/auth/sign-up/email")
      .set("Origin", TEST_ORIGIN)
      .send({ email: emailA, password, name: "User A" });
    expect(signUpA.status).toBeLessThan(300);
    const setCookieA = signUpA.headers["set-cookie"];
    expect(setCookieA?.[0]).toMatch(/HttpOnly/i);

    const sessionA = await agentA.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    expect(sessionA.body?.user?.email).toBe(emailA);

    const docId = randomUUID();
    const ownerAId = sessionA.body.user.id as string;
    await ctx.db.insert(documents).values({
      id: docId,
      userId: ownerAId,
      title: "Owned",
      filenameStem: "owned",
    });

    const own = await agentA
      .get(`/api/test/documents/${docId}`)
      .set("Origin", TEST_ORIGIN);
    expect(own.status).toBe(200);
    expect(own.body.document.id).toBe(docId);

    const agentB = request.agent(ctx.app);
    await signUp(agentB, emailB, password);
    const sessionB = await agentB.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const ownerBId = sessionB.body.user.id as string;
    expect(ownerBId).not.toBe(ownerAId);

    const cross = await agentB
      .get(`/api/test/documents/${docId}`)
      .set("Origin", TEST_ORIGIN);
    expect(cross.status).toBe(404);
    expect(cross.body.error.code).toBe("NOT_FOUND");

    const missing = await agentB
      .get(`/api/test/documents/${randomUUID()}`)
      .set("Origin", TEST_ORIGIN);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("NOT_FOUND");

    const malformed = await agentB.get("/api/test/documents/not-a-uuid").set("Origin", TEST_ORIGIN);
    expect(malformed.status).toBe(404);
    expect(malformed.body.error.code).toBe("NOT_FOUND");

    const staleCookie = sessionCookieValue(setCookieA);
    const signOut = await agentA.post("/api/auth/sign-out").set("Origin", TEST_ORIGIN);
    expect(signOut.status).toBeLessThan(300);

    const staleAgent = request.agent(ctx.app);
    const invalid = await staleAgent
      .get("/api/auth/get-session")
      .set("Cookie", staleCookie)
      .set("Origin", TEST_ORIGIN);
    expect(invalid.body?.session).toBeFalsy();

    const protectedAfterSignOut = await staleAgent
      .get(`/api/test/documents/${docId}`)
      .set("Cookie", staleCookie)
      .set("Origin", TEST_ORIGIN);
    expect(protectedAfterSignOut.status).toBe(401);
    expect(protectedAfterSignOut.body.error.code).toBe("UNAUTHORIZED");

    const wrongPasswordAgent = request.agent(ctx.app);
    const wrongPassword = await wrongPasswordAgent
      .post("/api/auth/sign-in/email")
      .set("Origin", TEST_ORIGIN)
      .send({ email: emailA, password: "not-the-right-password" });
    expect(wrongPassword.status).toBeGreaterThanOrEqual(400);
    const noSessionWrongPassword = await wrongPasswordAgent
      .get("/api/auth/get-session")
      .set("Origin", TEST_ORIGIN);
    expect(noSessionWrongPassword.body?.session).toBeFalsy();

    const agentASignIn = request.agent(ctx.app);
    const signIn = await agentASignIn
      .post("/api/auth/sign-in/email")
      .set("Origin", TEST_ORIGIN)
      .send({ email: emailA, password });
    expect(signIn.status).toBeLessThan(300);
    const sessionAfterSignIn = await agentASignIn
      .get("/api/auth/get-session")
      .set("Origin", TEST_ORIGIN);
    expect(sessionAfterSignIn.body?.user?.email).toBe(emailA);
  });
});