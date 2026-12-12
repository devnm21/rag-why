import { describe, expect, it } from "vitest";
import { loadEnv } from "../config/env.js";
import { isTrustedOrigin, trustedOrigins } from "./trusted-origins.js";

function envWith(overrides: Record<string, string>) {
  return loadEnv({ NODE_ENV: "test", ...overrides });
}

describe("trustedOrigins", () => {
  it("returns only the canonical origin when no extras are configured", () => {
    const appEnv = envWith({ NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
    expect(trustedOrigins(appEnv)).toEqual(["http://localhost:3000"]);
  });

  it("appends comma-separated extras after the canonical origin", () => {
    const appEnv = envWith({
      NEXT_PUBLIC_APP_URL: "https://rag.devnm.dev",
      EXTRA_TRUSTED_ORIGINS: "http://localhost:3000, http://127.0.0.1:3000",
    });
    expect(trustedOrigins(appEnv)).toEqual([
      "https://rag.devnm.dev",
      "http://localhost:3000",
      "http://127.0.0.1:3000",
    ]);
  });

  it("drops blank entries and de-duplicates", () => {
    const appEnv = envWith({
      NEXT_PUBLIC_APP_URL: "https://rag.devnm.dev",
      EXTRA_TRUSTED_ORIGINS: " , https://rag.devnm.dev,, http://localhost:3000 ,",
    });
    expect(trustedOrigins(appEnv)).toEqual([
      "https://rag.devnm.dev",
      "http://localhost:3000",
    ]);
  });

  it("tolerates a trailing slash on either side", () => {
    const appEnv = envWith({
      NEXT_PUBLIC_APP_URL: "https://rag.devnm.dev/",
      EXTRA_TRUSTED_ORIGINS: "http://localhost:3000/",
    });
    expect(isTrustedOrigin(appEnv, "https://rag.devnm.dev")).toBe(true);
    expect(isTrustedOrigin(appEnv, "http://localhost:3000")).toBe(true);
  });

  it("rejects missing, foreign, and near-miss origins", () => {
    const appEnv = envWith({
      NEXT_PUBLIC_APP_URL: "https://rag.devnm.dev",
      EXTRA_TRUSTED_ORIGINS: "http://localhost:3000",
    });
    expect(isTrustedOrigin(appEnv, undefined)).toBe(false);
    expect(isTrustedOrigin(appEnv, "https://evil.example")).toBe(false);
    expect(isTrustedOrigin(appEnv, "https://rag.devnm.dev.evil.example")).toBe(false);
    expect(isTrustedOrigin(appEnv, "http://rag.devnm.dev")).toBe(false);
  });
});
