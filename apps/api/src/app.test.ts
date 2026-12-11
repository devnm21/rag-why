import { HealthResponseSchema } from "@rag/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

describe("API boilerplate health endpoint", () => {
  it("GET /api/health returns 200 ok matching shared contract", async () => {
    const app = createApp();
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(HealthResponseSchema.parse(res.body)).toEqual({
      status: "ok",
      service: "rag-why-api",
    });
  });
});
