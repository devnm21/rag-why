import { toNodeHandler } from "better-auth/node";
import { env } from "../config/env.js";
import { db } from "../db/client.js";
import { createAuth } from "./auth.js";

export const auth = createAuth(db, env);
export const authHandler = toNodeHandler(auth);

export { createAuth } from "./auth.js";
export type { Auth } from "./auth.js";
export { requireAuth } from "./require-auth.js";