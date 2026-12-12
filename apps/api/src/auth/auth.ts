import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import type { AppEnv } from "../config/env.js";
import type { Db } from "../db/index.js";
import { schema } from "../db/domain-schema.js";
import { trustedOrigins } from "../http/trusted-origins.js";

export function createAuth(db: Db, appEnv: AppEnv) {
  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema,
    }),
    secret: appEnv.BETTER_AUTH_SECRET,
    baseURL: appEnv.BETTER_AUTH_URL,
    trustedOrigins: trustedOrigins(appEnv),
    emailAndPassword: {
      enabled: true,
    },
    session: {
      cookieCache: {
        enabled: false,
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;