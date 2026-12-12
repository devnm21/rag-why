import { describe, expect, it } from "vitest";
import { normalizeFilenameStem, suggestedTitle } from "./filename.js";

describe("normalizeFilenameStem", () => {
  it("normalizes common version, revision, and duplicate-download suffixes to the same stem", () => {
    const variants = [
      "Refund_Policy.pdf",
      "Refund_Policy_v1.pdf",
      "Refund_Policy_v2.pdf",
      "Refund_Policy_v1.2.pdf",
      "Refund Policy (1).pdf",
      "Refund Policy (2).pdf",
      "Refund-Policy-updated.pdf",
      "Refund_Policy_v2_final.pdf",
      "Refund_Policy_version_3.pdf",
      "Refund_Policy_revised.pdf",
    ];
    for (const name of variants) {
      expect(normalizeFilenameStem(name), name).toBe("refund_policy");
    }
  });

  it("preserves single-word stems like final.pdf or copy.pdf", () => {
    expect(normalizeFilenameStem("final.pdf")).toBe("final");
    expect(normalizeFilenameStem("copy.txt")).toBe("copy");
    expect(suggestedTitle("Refund Policy (1).pdf")).toBe("Refund Policy");
  });
});
