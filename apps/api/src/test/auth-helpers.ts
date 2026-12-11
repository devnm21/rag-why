import request from "supertest";
import { expect } from "vitest";
import { TEST_ORIGIN } from "./integration-context.js";

export async function signUp(
  agent: request.Agent,
  email: string,
  password = "password123456",
  name = "Test User",
): Promise<void> {
  const res = await signUpReturning(agent, email, password, name);
  expect(res.status).toBeGreaterThanOrEqual(200);
  expect(res.status).toBeLessThan(300);
}

export async function signUpReturning(
  agent: request.Agent,
  email: string,
  password = "password123456",
  name = "Test User",
): Promise<request.Response> {
  return agent
    .post("/api/auth/sign-up/email")
    .set("Origin", TEST_ORIGIN)
    .send({ email, password, name });
}

export function sessionCookieHeader(
  setCookieHeader: string[] | string | undefined,
): string {
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const sessionPair = headers
    .map((header) => header.split(";")[0]?.trim())
    .find((pair) => pair?.includes("session_token=") || pair?.includes("better-auth.session_token="));
  if (!sessionPair) {
    return "";
  }
  return sessionPair;
}

export function attachPdf(
  agent: request.Test,
  fieldName: string,
  filename: string,
  buffer: Buffer,
): request.Test {
  return agent.attach(fieldName, buffer, filename);
}