import { ObjectId } from "mongodb";
import { HttpError } from "../middleware/errors.js";

// turns a route param into an ObjectId or throws 400
export function toId(value: unknown, what = "id"): ObjectId {
  if (typeof value !== "string" || !ObjectId.isValid(value)) {
    throw new HttpError(400, `Invalid ${what}`);
  }
  return new ObjectId(value);
}

// for search boxes, so "(" or "*" dont break the regex
export function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
