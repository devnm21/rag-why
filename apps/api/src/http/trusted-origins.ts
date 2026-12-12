import type { AppEnv } from "../config/env.js";

/**
 * Every browser origin the API will accept. `NEXT_PUBLIC_APP_URL` is the
 * canonical origin; `EXTRA_TRUSTED_ORIGINS` adds aliases (a public tunnel
 * hostname alongside `http://localhost:3000`, for example).
 *
 * Origins are compared exactly, so trailing slashes are stripped here rather
 * than silently mismatching at request time.
 */
export function trustedOrigins(appEnv: AppEnv): string[] {
  const canonical = stripTrailingSlash(appEnv.NEXT_PUBLIC_APP_URL);
  const extras = (appEnv.EXTRA_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((value) => stripTrailingSlash(value.trim()))
    .filter((value) => value.length > 0);

  return [...new Set([canonical, ...extras])];
}

export function isTrustedOrigin(appEnv: AppEnv, origin: string | undefined): boolean {
  if (!origin) {
    return false;
  }
  return trustedOrigins(appEnv).includes(stripTrailingSlash(origin));
}

function stripTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}
