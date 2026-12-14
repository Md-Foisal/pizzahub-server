import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { config } from "../lib/config.js";
import { usersCol } from "../lib/db.js";
import type { AuthUser, Role, UserDoc } from "../lib/types.js";

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// better auth (jwt plugin) on the next app signs the token,
// we just need the public keys from it to check the signature
const jwks = createRemoteJWKSet(new URL(`${config.clientUrl}/api/auth/jwks`));

export function isPremium(user: Pick<UserDoc, "subscriptionPlan" | "subscriptionExpiresAt">) {
  if (user.subscriptionPlan !== "premium") return false;
  // no expiry saved yet = still active
  if (!user.subscriptionExpiresAt) return true;
  return new Date(user.subscriptionExpiresAt).getTime() > Date.now();
}

// step 1: check the token, then load the real user from db.
// role and blocked status always come from db, never from the token or body
export async function verifyToken(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized access, please sign in" });
  }

  let sub: string;
  try {
    const { payload } = await jwtVerify(header.slice(7), jwks, {
      issuer: config.clientUrl,
      audience: config.clientUrl,
    });
    sub = String(payload.sub ?? payload.id ?? "");
  } catch {
    return res.status(401).json({ message: "Session expired or token is invalid" });
  }

  if (!ObjectId.isValid(sub)) {
    return res.status(401).json({ message: "Unauthorized access" });
  }

  try {
    const doc = await (await usersCol()).findOne({ _id: new ObjectId(sub) });
    if (!doc) return res.status(401).json({ message: "User not found" });

    req.user = {
      id: doc._id.toHexString(),
      _id: doc._id,
      email: doc.email,
      name: doc.name,
      image: doc.image,
      role: doc.role ?? "customer",
      isBlocked: !!doc.isBlocked,
      isPremium: isPremium(doc),
      doc,
    };
    next();
  } catch (err) {
    next(err);
  }
}

// step 2: blocked users cant use anything private
export function notBlocked(req: Request, res: Response, next: NextFunction) {
  if (req.user?.isBlocked) {
    return res.status(403).json({ message: "Your account is blocked", code: "BLOCKED" });
  }
  next();
}

// step 3: role check, use like requireRole("admin")
export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: "Forbidden, you don't have access to this" });
    }
    next();
  };
}

// handy combos for routers
export const signedIn = [verifyToken, notBlocked];
export const verifyAdmin = [verifyToken, notBlocked, requireRole("admin")];
export const verifyVendor = [verifyToken, notBlocked, requireRole("vendor")];
export const verifyCustomer = [verifyToken, notBlocked, requireRole("customer")];
