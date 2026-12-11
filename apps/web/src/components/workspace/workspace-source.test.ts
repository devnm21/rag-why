import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WORKSPACE_DIR = fileURLToPath(new URL(".", import.meta.url));
const OVERLAY_PATH = fileURLToPath(
  new URL("../ui/OverlayDialog.tsx", import.meta.url),
);

const FORBIDDEN = [
  "fetch(",
  "/api/documents",
  "Refund Policy",
  "Master Services",
  "Q3 Financial",
  "Employee Handbook",
  "Make active",
  "Version history",
  "Source Inspector",
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
    .filter((name) => !name.endsWith(".test.ts"))
    .map((name) => join(directory, name));
}

describe("workspace shell source", () => {
  const files = [...sourceFiles(WORKSPACE_DIR), OVERLAY_PATH];

  it("ships the shell modules", () => {
    expect(files.length).toBeGreaterThan(3);
  });

  it("does not fetch documents or ship sample vault data", () => {
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const phrase of FORBIDDEN) {
        expect(text, `${file} contains ${phrase}`).not.toContain(phrase);
      }
    }
  });
});
