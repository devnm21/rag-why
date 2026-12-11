import { env } from "../config/env.js";
import { createDb, createPool } from "./index.js";

export const pool = createPool(env.DATABASE_URL);
export const db = createDb(pool);