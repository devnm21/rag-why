import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const AUTH_SHELL = readFileSync(
  fileURLToPath(new URL("./AuthShell.tsx", import.meta.url)),
  "utf8",
);
const GLOBALS = readFileSync(
  fileURLToPath(new URL("../../app/globals.css", import.meta.url)),
  "utf8",
);

describe("auth editorial panel", () => {
  it("shows a labelled, source-backed citation example", () => {
    for (const text of [
      "Answers with citations.",
      "Example",
      "How long do I have to submit an expense?",
      "30 days",
      "[1]",
      "Employees must submit expense reports within",
      "expense-policy.pdf · v2",
      "p. 4",
    ]) {
      expect(AUTH_SHELL).toContain(text);
    }
  });

  it("does not make the static example look interactive", () => {
    expect(AUTH_SHELL).not.toContain("<button");
    expect(AUTH_SHELL).not.toContain("<a ");
    expect(AUTH_SHELL).not.toContain("href=");
  });

  it("hides the bulky demo below 900px and on short viewports", () => {
    expect(GLOBALS).toContain(".auth-demo { display: none;");
    expect(GLOBALS).toContain("@media (min-width: 900px)");
    expect(GLOBALS).toContain(
      "@media (min-width: 900px) and (max-height: 560px)",
    );
  });
});
