import type { ObjectId } from "mongodb";

export type Role = "vendor" | "customer" | "admin";
export type ItemStatus = "pending" | "approved" | "rejected" | "inactive";
export type OrderStatus = "pending" | "accepted" | "rejected" | "cancelled";

// better auth owns this collection, we only read it and update a few fields
export interface UserDoc {
  _id: ObjectId;
  name: string;
  email: string;
  image?: string | null;
  role?: Role;
  isBlocked?: boolean;
  businessName?: string | null;
  // tablecloth name or photo url on top of the profile
  cover?: string | null;
  // customers only, filled in on the order form
  address?: string;
  // vendors only, shown on their shop page
  about?: string;
  subscriptionPlan?: "free" | "premium";
  subscriptionExpiresAt?: Date | null;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  roleLocked?: boolean;
  // saved menu item ids (customer wishlist)
  favorites?: ObjectId[];
  // vendor discount codes, kept on the vendor's own doc
  coupons?: CouponDoc[];
  createdAt?: Date;
}

export interface CouponDoc {
  _id: ObjectId;
  code: string;
  percent: number;
  active: boolean;
  expiresAt?: Date | null;
  uses: number;
  createdAt: Date;
}

export interface MenuItemDoc {
  _id?: ObjectId;
  vendorId: ObjectId;
  itemName: string;
  category: string;
  description: string;
  price: number;
  location: string;
  images: string[];
  status: ItemStatus;
  wasApproved?: boolean;
  createdAt: Date;
  updatedAt?: Date;
  // reviews live inside the item, avg and count are kept in sync on every new review
  reviews?: ReviewDoc[];
  ratingAvg?: number;
  ratingCount?: number;
  // "sold out today", cleared on its own once this time passes
  soldOutUntil?: Date;
}

export interface ReviewDoc {
  _id: ObjectId;
  customerId: ObjectId;
  name: string;
  image?: string | null;
  rating: number;
  comment: string;
  createdAt: Date;
}

export interface OrderDoc {
  _id?: ObjectId;
  itemId: ObjectId;
  vendorId: ObjectId;
  customerId: ObjectId;
  deliveryDate: string;
  deliveryAddress: string;
  message: string;
  status: OrderStatus;
  statusHistory: { status: OrderStatus; at: Date }[];
  // price snapshot at order time, plus the coupon if one was used
  price?: number;
  total?: number;
  couponCode?: string | null;
  discountPercent?: number;
  // orders from before cash on delivery don't have it
  paymentMethod?: "card" | "cash";
  createdAt: Date;
}

export interface TransactionDoc {
  _id?: ObjectId;
  vendorId: ObjectId;
  plan: "premium";
  amount: number;
  currency: string;
  stripeSessionId: string;
  stripeSubscriptionId?: string | null;
  status: "pending" | "paid" | "failed" | "cancelled" | "expired";
  createdAt: Date;
  updatedAt?: Date;
}

export interface AuthUser {
  id: string;
  _id: ObjectId;
  email: string;
  name: string;
  image?: string | null;
  role: Role;
  isBlocked: boolean;
  isPremium: boolean;
  doc: UserDoc;
}
