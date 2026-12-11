import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forwardConversations } from "./forward-conversations.js";

function parseSse(buffer: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const chunk of buffer.split("\n\n")) {
    if (!chunk.trim() || chunk.startsWith(":")) continue;
    const eventLine = chunk.split("\n").find((line) => line.startsWith("event: "));
    const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
    if (eventLine && dataLine) {
      events.push({
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)),
      });
    }
  }
  return events;
}

describe("conversations API proxy", () => {
  const upstream = http.createServer((req, res) => {
    if (req.method !== "POST") {
      res.statusCode = 405;
      res.end();
      return;
    }
    if (req.url === "/api/conversations/c/messages/retry") {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "59" });
      res.end(JSON.stringify({ error: { code: "CHAT_QUOTA_EXCEEDED", message: "Hourly limit reached" } }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.write(
      'event: accepted\ndata: {"conversationId":"11111111-1111-4111-8111-111111111111","clientTurnKey":"22222222-2222-4222-8222-222222222222","attemptId":"33333333-3333-4333-8333-333333333333"}\n\n',
    );
    setTimeout(() => {
      res.write(
        'event: done\ndata: {"conversationId":"11111111-1111-4111-8111-111111111111","clientTurnKey":"22222222-2222-4222-8222-222222222222","attemptId":"33333333-3333-4333-8333-333333333333","status":"answered"}\n\n',
      );
      res.end();
    }, 40);
  });

  beforeAll(() => {
    upstream.listen(0);
    const port = (upstream.address() as AddressInfo).port;
    vi.stubEnv("API_INTERNAL_URL", `http://127.0.0.1:${port}`);
  });

  afterAll(() => {
    upstream.close();
    vi.unstubAllEnvs();
  });

  it("forwards the SSE body without buffering through accepted", async () => {
    const request = new Request("http://localhost/api/conversations/c/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: true }),
    });

    const response = await forwardConversations(request);
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    expect(reader).toBeTruthy();
    let buffer = "";
    const first = await reader!.read();
    buffer += new TextDecoder().decode(first.value);
    expect(parseSse(buffer).some((event) => event.event === "accepted")).toBe(true);
    while (true) {
      const next = await reader!.read();
      if (next.done) break;
      buffer += new TextDecoder().decode(next.value);
    }
    expect(parseSse(buffer).some((event) => event.event === "done")).toBe(true);
  });

  it("preserves the retry delay on a quota rejection", async () => {
    const request = new Request("http://localhost/api/conversations/c/messages/retry", {
      method: "POST",
      body: "{}",
    });

    const response = await forwardConversations(request);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("59");
    expect(await response.json()).toMatchObject({ error: { code: "CHAT_QUOTA_EXCEEDED" } });
  });
});
