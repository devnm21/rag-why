import request from "supertest";
import { expect } from "vitest";
import { TEST_ORIGIN } from "./integration-context.js";

export async function signUp(
  agent: request.Agent,
  email: string,
  password = "password123456",
  name = "Test User",
): Promise<void> {
  const res = await agent
    .post("/api/auth/sign-up/email")
    .set("Origin", TEST_ORIGIN)
    .send({ email, password, name });
  expect(res.status).toBeGreaterThanOrEqual(200);
  expect(res.status).toBeLessThan(300);
}

export function attachPdf(
  agent: request.Test,
  fieldName: string,
  filename: string,
  buffer: Buffer,
): request.Test {
  return agent.attach(fieldName, buffer, filename);
}