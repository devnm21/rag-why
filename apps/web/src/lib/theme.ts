export const THEME_COOKIE_NAME = "rag_theme" as const;
export const THEME_COOKIE_MAX_AGE_SECONDS = 31536000 as const;

export type Theme = "dark" | "light";

export function parseThemeCookie(
  value: string | null | undefined,
): Theme {
  return value === "dark" ? "dark" : "light";
}

export function parseThemeCookieHeader(
  header: string | null | undefined,
): Theme {
  if (!header) {
    return "light";
  }
  const prefix = `${THEME_COOKIE_NAME}=`;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return parseThemeCookie(trimmed.slice(prefix.length));
    }
  }
  return "light";
}

export function nextTheme(theme: Theme): Theme {
  return theme === "dark" ? "light" : "dark";
}

export function buildThemeCookie(theme: Theme, secure: boolean): string {
  const base = `${THEME_COOKIE_NAME}=${theme}; Path=/; SameSite=Lax; Max-Age=${THEME_COOKIE_MAX_AGE_SECONDS}`;
  return secure ? `${base}; Secure` : base;
}
