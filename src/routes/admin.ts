import { Router } from "express";
import type { Document } from "mongodb";
import { z } from "zod";
import { FREE_ITEM_LIMIT } from "../lib/config.js";
import { itemsCol, ordersCol, txCol, usersCol } from "../lib/db.js";
import { escapeRegex, toId } from "../lib/ids.js";
import { publicUser, vendorLookup } from "../lib/shape.js";
import { parse } from "../lib/validate.js";
import { isPremium, verifyAdmin } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();
router.use(...verifyAdmin);

// overview numbers + data for the charts
router.get("/stats", async (_req, res, next) => {
  try {
    const [users, items, orders, tx] = await Promise.all([usersCol(), itemsCol(), ordersCol(), txCol()]);

    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5, 1);
    sixMonthsAgo.setHours(0, 0, 0, 0);

    const [totalUsers, totalVendors, totalCustomers, totalItems, pendingItems, totalTransactions, totalOrders, usersByRole, itemsByStatus, revenueAgg, monthly] =
      await Promise.all([
        users.countDocuments({}),
        users.countDocuments({ role: "vendor" }),
        users.countDocuments({ $or: [{ role: "customer" }, { role: { $exists: false } }] }),
        items.countDocuments({}),
        items.countDocuments({ status: "pending" }),
        tx.countDocuments({}),
        orders.countDocuments({}),
        users.aggregate<{ _id: string; count: number }>([{ $group: { _id: { $ifNull: ["$role", "customer"] }, count: { $sum: 1 } } }]).toArray(),
        items.aggregate<{ _id: string; count: number }>([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
        tx.aggregate<{ _id: null; total: number }>([{ $match: { status: "paid" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]).toArray(),
        tx
          .aggregate<{ _id: string; amount: number }>([
            { $match: { status: "paid", createdAt: { $gte: sixMonthsAgo } } },
            { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, amount: { $sum: "$amount" } } },
          ])
          .toArray(),
      ]);

    // fill empty months with 0 so the chart has all 6 bars
    const revenueLast6Months = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(sixMonthsAgo);
      d.setMonth(sixMonthsAgo.getMonth() + i);
      const key = d.toISOString().slice(0, 7);
      return { month: key, amount: monthly.find((m) => m._id === key)?.amount ?? 0 };
    });

    res.json({
      totalUsers,
      totalVendors,
      totalCustomers,
      totalItems,
      pendingItems,
      totalTransactions,
      totalOrders,
      revenue: revenueAgg[0]?.total ?? 0,
      usersByRole: usersByRole.map((r) => ({ role: r._id, count: r.count })),
      itemsByStatus: itemsByStatus.map((s) => ({ status: s._id, count: s.count })),
      revenueLast6Months,
    });
  } catch (err) {
    next(err);
  }
});

router.get("/users", async (req, res, next) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const filter: Document = {};
    if (q.search?.trim()) {
      const rx = new RegExp(escapeRegex(q.search.trim()), "i");
      filter.$or = [{ name: rx }, { email: rx }];
    }
    if (q.role && q.role !== "all") {
      filter.role = q.role === "customer" ? { $in: ["customer", null] } : q.role;
    }
    const docs = await (await usersCol()).find(filter).sort({ createdAt: -1 }).toArray();
    res.json({ users: docs.map(publicUser) });
  } catch (err) {
    next(err);
  }
});

router.get("/users/:id", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "user id");
    const doc = await (await usersCol()).findOne({ _id });
    if (!doc) throw new HttpError(404, "User not found");

    const [items, ordersPlaced, ordersReceived] = await Promise.all([
      (await itemsCol()).countDocuments({ vendorId: _id }),
      (await ordersCol()).countDocuments({ customerId: _id }),
      (await ordersCol()).countDocuments({ vendorId: _id }),
    ]);
    res.json({ user: publicUser(doc), stats: { items, ordersPlaced, ordersReceived } });
  } catch (err) {
    next(err);
  }
});

router.patch("/users/:id/block", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "user id");
    const { blocked } = parse(z.object({ blocked: z.boolean() }), req.body);

    if (_id.equals(req.user!._id)) throw new HttpError(403, "You can't block yourself");
    const users = await usersCol();
    const target = await users.findOne({ _id });
    if (!target) throw new HttpError(404, "User not found");
    if (target.role === "admin") throw new HttpError(403, "Admins can't be blocked");

    const updated = await users.findOneAndUpdate(
      { _id },
      { $set: { isBlocked: blocked, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json({ user: publicUser(updated!) });
  } catch (err) {
    next(err);
  }
});

router.get("/items", async (req, res, next) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const match: Document = {};
    if (q.search?.trim()) {
      const rx = new RegExp(escapeRegex(q.search.trim()), "i");
      match.$or = [{ itemName: rx }, { description: rx }, { location: rx }];
    }
    if (q.status && q.status !== "all") match.status = q.status;
    if (q.category && q.category !== "all") match.category = q.category;

    const items = await (await itemsCol())
      .aggregate([{ $match: match }, { $sort: { createdAt: -1 } }, ...vendorLookup])
      .toArray();
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

router.patch("/items/:id/status", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "menu item id");
    const { status } = parse(z.object({ status: z.enum(["approved", "rejected", "inactive"]) }), req.body);

    // approving an item that was off still has to respect the free plan limit
    if (status === "approved") {
      const current = await (await itemsCol()).findOne({ _id });
      if (current && current.status !== "approved" && current.status !== "pending") {
        const vendor = await (await usersCol()).findOne({ _id: current.vendorId });
        if (vendor && !isPremium(vendor as never)) {
          const active = await (await itemsCol()).countDocuments({
            vendorId: current.vendorId,
            status: { $in: ["pending", "approved"] },
          });
          if (active >= FREE_ITEM_LIMIT) {
            throw new HttpError(403, "This vendor is on the free plan and already has 3 active items", "LIMIT");
          }
        }
      }
    }

    const set: Document = { status, updatedAt: new Date() };
    if (status === "approved") set.wasApproved = true;

    const item = await (await itemsCol()).findOneAndUpdate({ _id }, { $set: set }, { returnDocument: "after" });
    if (!item) throw new HttpError(404, "Menu item not found");
    res.json({ item });
  } catch (err) {
    next(err);
  }
});

router.delete("/items/:id", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "menu item id");
    const result = await (await itemsCol()).deleteOne({ _id });
    if (!result.deletedCount) throw new HttpError(404, "Menu item not found");
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// read only on purpose, there is no route to edit a payment record
router.get("/transactions", async (_req, res, next) => {
  try {
    const transactions = await (await txCol())
      .aggregate([
        { $sort: { createdAt: -1 } },
        {
          $lookup: {
            from: "user",
            localField: "vendorId",
            foreignField: "_id",
            as: "vendor",
            pipeline: [{ $project: { name: 1, email: 1, image: 1, businessName: 1 } }],
          },
        },
        { $unwind: { path: "$vendor", preserveNullAndEmptyArrays: true } },
      ])
      .toArray();
    res.json({ transactions });
  } catch (err) {
    next(err);
  }
});

export default router;
