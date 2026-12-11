import type { Auth } from "./auth.js";
import { fromNodeHeaders } from "better-auth/node";
import type { RequestHandler } from "express";
import { AppHttpError } from "../http/errors.js";

export type AuthenticatedUser = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  image?: string | null;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function requireAuth(auth: Auth): RequestHandler {
  return async (req, res, next) => {
    try {
      const session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      });
      if (!session?.user) {
        throw new AppHttpError(401, "UNAUTHORIZED", "Authentication required");
      }
      req.user = {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        emailVerified: session.user.emailVerified,
        image: session.user.image,
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}