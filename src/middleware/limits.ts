import { rateLimit, type Options } from "express-rate-limit";

const MINUTE = 60 * 1000;

// the counters live in memory. on vercel every running instance has its own,
// so this slows down a script hammering the api, it's not a hard global cap
function limiter(options: Partial<Options>) {
  return rateLimit({
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ message: "Too many requests, please wait a bit and try again", code: "RATE_LIMIT" });
    },
    ...options,
  });
}

// high enough for a few people on the same wifi, each page is only 2-5 calls
export const apiLimit = limiter({ windowMs: MINUTE, limit: 300 });

// orders, coupon checks, edits, anything that isn't just reading
export const writeLimit = limiter({
  windowMs: MINUTE,
  limit: 100,
  skip: (req) => req.method === "GET" || req.method === "HEAD",
});

// every call here opens a new stripe session
export const checkoutLimit = limiter({ windowMs: 10 * MINUTE, limit: 10 });
