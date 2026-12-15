import type { NextFunction, Request, Response } from "express";

// we only send json, so browsers shouldn't guess the type, frame it or load anything from it
export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
    // the site is on another domain and has to be able to read the api
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  next();
}
