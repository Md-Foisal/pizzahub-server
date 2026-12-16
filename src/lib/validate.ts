import { z } from "zod";
import { HttpError } from "../middleware/errors.js";
import { CATEGORIES, CLOTHS, COVER_PHOTOS } from "./config.js";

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
  couponCode: z.string().trim().max(16, "Coupon code is too long").optional(),
  paymentMethod: z.enum(["card", "cash"], { message: "Pick how you want to pay" }).default("card"),
});

const couponCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{4,16}$/, "Code must be 4-16 letters or numbers");

export const couponSchema = z.object({
  code: couponCode,
  percent: z.coerce.number().int("Discount must be a whole number").min(5, "Discount must be 5-50%").max(50, "Discount must be 5-50%"),
  // yyyy-mm-dd, coupon works through the end of that day
  expiresAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid expiry date")
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

export const couponCheckSchema = z.object({
  itemId: z.string().min(1, "Item is required"),
  code: z.string().trim().min(1, "Enter a coupon code").max(16, "Coupon code is too long"),
});

export const stockSchema = z.object({
  soldOut: z.boolean({ message: "soldOut must be true or false" }),
});

export const profileSchema = z.object({
  name: z.string().trim().min(2, "Name is too short").max(60).optional(),
  image: z.union([url, z.literal(""), z.null()]).optional(),
  businessName: z.string().trim().max(80).optional(),
  // one of our tablecloths or ready photos, or a photo uploaded through the site
  cover: z
    .union([z.enum([...CLOTHS, ...COVER_PHOTOS]), z.string().regex(/^https:\/\/i\.ibb\.co\/\S+$/), z.null()], { message: "Pick a cover from the list or upload a photo" })
    .optional(),
  address: z.string().trim().max(200, "Address is too long").optional(),
  about: z.string().trim().max(160, "Keep it under 160 characters").optional(),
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
