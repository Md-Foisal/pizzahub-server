import { Router } from "express";
import type { Document } from "mongodb";
import { CATEGORIES } from "../lib/config.js";
import { itemsCol } from "../lib/db.js";
import { escapeRegex, toId } from "../lib/ids.js";
import { vendorLookup } from "../lib/shape.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();

// hide items whose vendor got blocked
// reviews have their own endpoint, so list and details only carry avg + count
const vendorOk: Document[] = [
  { $project: { reviews: 0 } },
  {
    $addFields: {
      ratingAvg: { $ifNull: ["$ratingAvg", 0] },
      ratingCount: { $ifNull: ["$ratingCount", 0] },
      // sold out flag turns itself off once the day is over
      soldOut: { $gt: [{ $ifNull: ["$soldOutUntil", null] }, "$$NOW"] },
    },
  },
  ...vendorLookup,
  { $match: { "vendor.isBlocked": { $ne: true } } },
];

const SORTS: Record<string, Document> = {
  newest: { createdAt: -1 },
  price_asc: { price: 1, createdAt: -1 },
  price_desc: { price: -1, createdAt: -1 },
};

// GET /api/menu?search=&category=&location=&sort=&minPrice=&maxPrice=&page=&limit=
router.get("/", async (req, res, next) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const match: Document = { status: "approved" };

    if (q.search?.trim()) {
      const rx = new RegExp(escapeRegex(q.search.trim()), "i");
      match.$or = [{ itemName: rx }, { description: rx }, { category: rx }, { location: rx }];
    }
    if (q.category && q.category !== "all") match.category = q.category;
    if (q.location && q.location !== "all") match.location = q.location;

    const min = Number(q.minPrice);
    const max = Number(q.maxPrice);
    if (!Number.isNaN(min) && q.minPrice) match.price = { ...(match.price || {}), $gte: min };
    if (!Number.isNaN(max) && q.maxPrice) match.price = { ...(match.price || {}), $lte: max };

    const sort = SORTS[q.sort ?? "newest"] ?? SORTS.newest;
    const limit = Math.min(Math.max(Number(q.limit) || 12, 1), 50);
    const page = Math.max(Number(q.page) || 1, 1);

    const [result] = await (await itemsCol())
      .aggregate([
        { $match: match },
        ...vendorOk,
        {
          $facet: {
            items: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }],
            total: [{ $count: "n" }],
          },
        },
      ])
      .toArray();

    const total = result?.total?.[0]?.n ?? 0;
    res.json({ items: result?.items ?? [], total, page, pages: Math.max(Math.ceil(total / limit), 1) });
  } catch (err) {
    next(err);
  }
});

// premium shops go first, thats the "featured placement" perk
router.get("/featured", async (_req, res, next) => {
  try {
    const items = await (await itemsCol())
      .aggregate([
        { $match: { status: "approved" } },
        ...vendorOk,
        { $sort: { "vendor.isPremium": -1, createdAt: -1 } },
        { $limit: 8 },
      ])
      .toArray();
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

router.get("/locations", async (_req, res, next) => {
  try {
    const locations = await (await itemsCol()).distinct("location", { status: "approved" });
    res.json({ locations: locations.sort() });
  } catch (err) {
    next(err);
  }
});

router.get("/categories", async (_req, res, next) => {
  try {
    const counts = await (await itemsCol())
      .aggregate<{ _id: string; count: number }>([
        { $match: { status: "approved" } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
      ])
      .toArray();
    const categories = CATEGORIES.map((name) => ({
      name,
      count: counts.find((c) => c._id === name)?.count ?? 0,
    }));
    res.json({ categories });
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "menu item id");
    const [item] = await (await itemsCol())
      .aggregate([{ $match: { _id, status: "approved" } }, ...vendorOk])
      .toArray();
    if (!item) throw new HttpError(404, "Menu item not found or not available");
    res.json({ item });
  } catch (err) {
    next(err);
  }
});

export default router;
