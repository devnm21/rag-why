import type { RequestHandler } from "express";
import type { AppEnv } from "../config/env.js";
import { AppHttpError } from "./errors.js";
import { isTrustedOrigin } from "./trusted-origins.js";

export function requireTrustedOrigin(appEnv: AppEnv): RequestHandler {
  return (req, _res, next) => {
    if (!isTrustedOrigin(appEnv, req.headers.origin)) {
      next(new AppHttpError(403, "FORBIDDEN_ORIGIN", "Origin not allowed"));
      return;
    }
    next();
  };
}
