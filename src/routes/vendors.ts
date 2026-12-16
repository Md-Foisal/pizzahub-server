import { Router } from "express";
import { ObjectId, type Document } from "mongodb";
import { itemsCol, usersCol } from "../lib/db.js";
import type { UserDoc } from "../lib/types.js";
import { isPremium } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();

// public shop pages, no auth here. only safe fields leave this file

type Stats = { itemCount: number; locations: string[]; categories: string[]; ratingSum: number; ratingCount: number };

// per vendor numbers from their approved items.
// shop rating = every review counted once, so avg is weighted by each item's count
async function statsFor(vendorIds?: ObjectId[]) {
  const match: Document = { status: "approved" };
  if (vendorIds) match.vendorId = { $in: vendorIds };

  const rows = await (await itemsCol())
    .aggregate<Stats & { _id: ObjectId }>([
      { $match: match },
      {
        $group: {
          _id: "$vendorId",
          itemCount: { $sum: 1 },
          locations: { $addToSet: "$location" },
          categories: { $addToSet: "$category" },
          ratingSum: { $sum: { $multiply: [{ $ifNull: ["$ratingAvg", 0] }, { $ifNull: ["$ratingCount", 0] }] } },
          ratingCount: { $sum: { $ifNull: ["$ratingCount", 0] } },
        },
      },
    ])
    .toArray();

  return new Map(rows.map((r) => [r._id.toHexString(), r]));
}

function shopCard(user: UserDoc, s: Stats) {
  return {
    _id: String(user._id),
    name: user.businessName || user.name,
    image: user.image ?? null,
    isPremium: isPremium(user),
    itemCount: s.itemCount,
    locations: s.locations.filter(Boolean).sort(),
    categories: s.categories.filter(Boolean).sort(),
    ratingAvg: s.ratingCount ? Math.round((s.ratingSum / s.ratingCount) * 10) / 10 : 0,
    ratingCount: s.ratingCount,
  };
}

const publicFields = { name: 1, businessName: 1, cover: 1, about: 1, image: 1, subscriptionPlan: 1, subscriptionExpiresAt: 1, createdAt: 1 };

// GET /api/vendors -> every open shop with at least one approved item
router.get("/", async (_req, res, next) => {
  try {
    const stats = await statsFor();
    const ids = [...stats.keys()].map((id) => new ObjectId(id));

    const users = await (await usersCol())
      .find({ _id: { $in: ids }, role: "vendor", isBlocked: { $ne: true } }, { projection: publicFields })
      .toArray();

    const vendors = users
      .map((u) => shopCard(u, stats.get(u._id.toHexString())!))
      // premium first, then the better rated, then the bigger menu
      .sort(
        (a, b) =>
          Number(b.isPremium) - Number(a.isPremium) ||
          b.ratingAvg - a.ratingAvg ||
          b.ratingCount - a.ratingCount ||
          b.itemCount - a.itemCount,
      );

    res.json({ vendors });
  } catch (err) {
    next(err);
  }
});

// GET /api/vendors/:id -> shop profile + its approved items
router.get("/:id", async (req, res, next) => {
  try {
    const raw = req.params.id;
    if (!ObjectId.isValid(raw)) throw new HttpError(404, "Restaurant not found");
    const _id = new ObjectId(raw);

    const user = await (await usersCol()).findOne(
      { _id, role: "vendor", isBlocked: { $ne: true } },
      { projection: publicFields },
    );
    if (!user) throw new HttpError(404, "Restaurant not found");

    const docs = await (await itemsCol())
      .find({ vendorId: _id, status: "approved" }, { projection: { reviews: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    const empty: Stats = { itemCount: 0, locations: [], categories: [], ratingSum: 0, ratingCount: 0 };
    const vendor = { ...shopCard(user, (await statsFor([_id])).get(raw.toLowerCase()) ?? empty), joinedAt: user.createdAt ?? null, cover: user.cover ?? null, about: user.about ?? "" };

    // menu cards read item.vendor, so attach the small public version
    const now = Date.now();
    const cardVendor = { _id: vendor._id, name: user.name, businessName: user.businessName ?? null, image: vendor.image, isPremium: vendor.isPremium };
    const items = docs.map((d) => {
      const soldOutUntil = (d as Document).soldOutUntil as Date | string | null | undefined;
      return {
        ...d,
        ratingAvg: d.ratingAvg ?? 0,
        ratingCount: d.ratingCount ?? 0,
        soldOut: !!soldOutUntil && new Date(soldOutUntil).getTime() > now,
        vendor: cardVendor,
      };
    });

    res.json({ vendor, items });
  } catch (err) {
    next(err);
  }
});

export default router;
