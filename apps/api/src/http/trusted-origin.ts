import type { RequestHandler } from "express";
import type { AppEnv } from "../config/env.js";
import { AppHttpError } from "./errors.js";

export function requireTrustedOrigin(appEnv: AppEnv): RequestHandler {
  return (req, _res, next) => {
    const origin = req.headers.origin;
    if (origin !== appEnv.NEXT_PUBLIC_APP_URL) {
      next(new AppHttpError(403, "FORBIDDEN_ORIGIN", "Origin not allowed"));
      return;
    }
    next();
  };
}