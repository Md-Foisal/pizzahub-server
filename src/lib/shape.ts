import type { Document } from "mongodb";

// $lookup stages to attach vendor / customer / item info to a list.
// only safe public fields are kept
export const vendorLookup: Document[] = [
  {
    $lookup: {
      from: "user",
      localField: "vendorId",
      foreignField: "_id",
      as: "vendor",
      pipeline: [
        {
          $project: {
            name: 1,
            image: 1,
            businessName: 1,
            isBlocked: 1,
            isPremium: {
              $and: [
                { $eq: ["$subscriptionPlan", "premium"] },
                {
                  $or: [
                    { $not: ["$subscriptionExpiresAt"] },
                    { $gt: ["$subscriptionExpiresAt", "$$NOW"] },
                  ],
                },
              ],
            },
          },
        },
      ],
    },
  },
  { $unwind: { path: "$vendor", preserveNullAndEmptyArrays: true } },
];

export const customerLookup: Document[] = [
  {
    $lookup: {
      from: "user",
      localField: "customerId",
      foreignField: "_id",
      as: "customer",
      pipeline: [{ $project: { name: 1, email: 1, image: 1 } }],
    },
  },
  { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },
];

export const itemLookup: Document[] = [
  {
    $lookup: {
      from: "menuItems",
      localField: "itemId",
      foreignField: "_id",
      as: "item",
      pipeline: [{ $project: { itemName: 1, images: 1, price: 1, category: 1, location: 1 } }],
    },
  },
  { $unwind: { path: "$item", preserveNullAndEmptyArrays: true } },
];

// what a user looks like when we send it back
export function publicUser(doc: Document) {
  return {
    id: String(doc._id),
    name: doc.name,
    email: doc.email,
    image: doc.image ?? null,
    role: doc.role ?? "customer",
    isBlocked: !!doc.isBlocked,
    businessName: doc.businessName ?? null,
    cover: doc.cover ?? null,
    address: doc.address ?? "",
    about: doc.about ?? "",
    subscriptionPlan: doc.subscriptionPlan ?? "free",
    subscriptionExpiresAt: doc.subscriptionExpiresAt ?? null,
    roleLocked: !!doc.roleLocked,
    createdAt: doc.createdAt ?? null,
  };
}
