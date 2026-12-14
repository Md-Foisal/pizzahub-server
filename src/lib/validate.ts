import { z } from "zod";
import { HttpError } from "../middleware/errors.js";
import { CATEGORIES } from "./config.js";

const url = z.string().trim().url("Image must be a valid url");

export const itemSchema = z.object({
  itemName: z.string().trim().min(2, "Item name is too short").max(80, "Item name is too long"),
  category: z.enum(CATEGORIES, { message: "Pick a valid category" }),
  description: z.string().trim().min(10, "Description needs at least 10 characters").max(1000),
  price: z.coerce.number().positive("Price must be more than 0").max(1000, "Price looks too high"),
  location: z.string().trim().min(2, "Location is required").max(80),
  images: z.array(url).min(1, "Upload at least one image").max(5, "Max 5 images"),
});

export const itemUpdateSchema = itemSchema.partial();

const today = () => new Date().toISOString().slice(0, 10);

export const orderSchema = z.object({
  itemId: z.string().min(1, "Item is required"),
  deliveryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a delivery date")
    .refine((d) => d >= today(), "Delivery date can't be in the past"),
  deliveryAddress: z.string().trim().min(5, "Address is too short").max(200),
  message: z.string().trim().max(300, "Message is too long").optional().default(""),
});

export const profileSchema = z.object({
  name: z.string().trim().min(2, "Name is too short").max(60).optional(),
  image: z.union([url, z.literal(""), z.null()]).optional(),
  businessName: z.string().trim().max(80).optional(),
});

export const reviewSchema = z.object({
  rating: z.coerce.number().int("Rating must be a whole number").min(1, "Pick a rating from 1 to 5").max(5, "Pick a rating from 1 to 5"),
  comment: z.string().trim().min(3, "Comment needs at least 3 characters").max(500, "Comment can be 500 characters max"),
});

// parse or throw a 400 with the first readable message
export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(400, result.error.issues[0]?.message || "Invalid data");
  }
  return result.data;
}
