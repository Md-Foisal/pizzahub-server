import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env variable: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT) || 5000,
  mongoUri: required("MONGODB_URI"),
  dbName: process.env.DB_NAME || "pizzahub",
  clientUrl: required("CLIENT_URL").replace(/\/$/, ""),
  stripeKey: process.env.STRIPE_SECRET_KEY || "",
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",
  premiumPriceCents: Number(process.env.PREMIUM_PRICE_CENTS) || 1900,
  // for the order emails, gmail works with an app password
  smtp: {
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT) || 465,
    user: process.env.SMTP_USER || "",
    // google shows the app password with spaces in it
    pass: (process.env.SMTP_PASS || "").replace(/\s/g, ""),
  },
};

// free vendors can keep this many items live (pending + approved)
export const FREE_ITEM_LIMIT = 3;

export const CATEGORIES = [
  "Classic Pizzas",
  "Vegetarian Pizzas",
  "Meat Lovers",
  "Specialty / Gourmet Pizzas",
  "Sides & Appetizers",
  "Beverages & Desserts",
] as const;

// the tablecloths a profile can have, the client draws them
export const CLOTHS = ["tomato", "basil", "lemon", "kraft", "slate"] as const;
// ready photos, the files live in the client
export const COVER_PHOTOS = ["oven", "dough", "pizza", "terrace"] as const;
