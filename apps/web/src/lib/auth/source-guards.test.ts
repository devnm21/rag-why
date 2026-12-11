import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FORBIDDEN_RESET_COPY = ["Forgot", "password"].join(" ");
const FORBIDDEN_AUTH_PACKAGE = ["next", "auth"].join("-");
const CLIENT_FACTORY = "create" + "AuthClient";

function listSourceFiles(directory: string): string[] {
  const entries = readdirSync(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      if (!entry.name.includes(".test.")) {
        files.push(fullPath);
      }
    }
  }
  return files;
}

describe("shipped source guards", () => {
  const sourceFiles = listSourceFiles(SRC_ROOT);
  const shippedSources = sourceFiles.map((file) => ({
    file,
    text: readFileSync(file, "utf8"),
  }));

  it("finds shipped source files to guard", () => {
    expect(sourceFiles.length).toBeGreaterThan(0);
  });

  it("does not ship a password reset affordance copy", () => {
    for (const { file, text } of shippedSources) {
      expect(text, file).not.toContain(FORBIDDEN_RESET_COPY);
    }
  });

  it("does not reference a different auth library", () => {
    for (const { file, text } of shippedSources) {
      expect(text, file).not.toContain(FORBIDDEN_AUTH_PACKAGE);
    }
  });

  it("only builds the auth client from better-auth/react", () => {
    const importPattern = new RegExp(
      `${CLIENT_FACTORY}[\\s\\S]{0,200}?from\\s+["']([^"']+)["']`,
      "g",
    );
    let sawFactoryImport = false;
    for (const { file, text } of shippedSources) {
      for (const match of text.matchAll(importPattern)) {
        sawFactoryImport = true;
        expect(match[1], file).toBe("better-auth/react");
      }
      if (text.includes(CLIENT_FACTORY) && !text.includes("better-auth/react")) {
        throw new Error(`${file} uses ${CLIENT_FACTORY} without better-auth/react`);
      }
    }
    expect(sawFactoryImport).toBe(true);
  });

  it("does not ship a fake session module", () => {
    for (const file of sourceFiles) {
      const base = file.split("/").pop() ?? "";
      expect(base.toLowerCase()).not.toContain("mock");
      expect(base.toLowerCase()).not.toContain("fake");
      expect(base.toLowerCase()).not.toContain("stub");
    }
    const joined = shippedSources.map(({ text }) => text).join("\n");
    expect(joined.toLowerCase()).not.toContain("mock-session");
    expect(joined.toLowerCase()).not.toContain("fake-session");
    expect(joined.toLowerCase()).not.toContain("in-memory user");
  });

  it("globals.css carries both border-input token values", () => {
    const cssPath = join(SRC_ROOT, "app", "globals.css");
    const css = readFileSync(cssPath, "utf8");
    expect(css).toContain("--border-input: #82807A");
    expect(css).toContain("--border-input: #8B8776");
    expect(css).toContain("color-scheme: light");
    expect(css).toContain("color-scheme: dark");
  });
});
