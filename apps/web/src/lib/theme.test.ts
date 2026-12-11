import { describe, expect, it } from "vitest";
import {
  buildThemeCookie,
  nextTheme,
  parseThemeCookie,
  parseThemeCookieHeader,
} from "./theme";

describe("parseThemeCookie", () => {
  it("resolves missing values to light", () => {
    expect(parseThemeCookie(undefined)).toBe("light");
    expect(parseThemeCookie(null)).toBe("light");
    expect(parseThemeCookie("")).toBe("light");
  });

  it("resolves the exact dark value to dark", () => {
    expect(parseThemeCookie("dark")).toBe("dark");
  });

  it("resolves the exact light value to light", () => {
    expect(parseThemeCookie("light")).toBe("light");
  });

  it("resolves DARK to light because only the exact dark value counts", () => {
    expect(parseThemeCookie("DARK")).toBe("light");
  });

  it("resolves a value with a trailing separator to light", () => {
    expect(parseThemeCookie("dark; ")).toBe("light");
  });
});

describe("parseThemeCookieHeader", () => {
  it("reads rag_theme from a raw cookie header", () => {
    expect(parseThemeCookieHeader("rag_theme=dark; other=1")).toBe("dark");
    expect(parseThemeCookieHeader("other=1; rag_theme=light")).toBe("light");
    expect(parseThemeCookieHeader("rag_theme=DARK")).toBe("light");
    expect(parseThemeCookieHeader("other=dark")).toBe("light");
    expect(parseThemeCookieHeader(null)).toBe("light");
  });
});

describe("nextTheme", () => {
  it("flips between light and dark", () => {
    expect(nextTheme("light")).toBe("dark");
    expect(nextTheme("dark")).toBe("light");
  });
});

describe("buildThemeCookie", () => {
  it("builds the fixed cookie string without Secure on http", () => {
    expect(buildThemeCookie("dark", false)).toBe(
      "rag_theme=dark; Path=/; SameSite=Lax; Max-Age=31536000",
    );
  });

  it("adds Secure on https", () => {
    expect(buildThemeCookie("light", true)).toBe(
      "rag_theme=light; Path=/; SameSite=Lax; Max-Age=31536000; Secure",
    );
  });
});
