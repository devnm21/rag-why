import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { rankRetrievalCandidates } from "../rag/rank.js";

const fixtureSchema = z.object({
  denseIds: z.array(z.string().uuid()),
  lexicalIds: z.array(z.string().uuid()),
  expectedFusedOrder: z.array(z.string().uuid()),
});

describe("eval retrieval fixture", () => {
  it("matches expected fused chunk order without provider calls", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "../../eval");
    const fixture = fixtureSchema.parse(JSON.parse(readFileSync(join(dir, "retrieval-fixture.json"), "utf8")));
    const fused = rankRetrievalCandidates({
      denseIds: fixture.denseIds,
      lexicalIds: fixture.lexicalIds,
    }).map((row) => row.chunkId);
    expect(fused).toEqual(fixture.expectedFusedOrder);
  });
});