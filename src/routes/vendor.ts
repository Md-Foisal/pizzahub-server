import { Router } from "express";
import type { ObjectId } from "mongodb";
import { z } from "zod";
import { FREE_ITEM_LIMIT } from "../lib/config.js";
import { itemsCol, ordersCol, txCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import { customerLookup, itemLookup } from "../lib/shape.js";
import type { AuthUser } from "../lib/types.js";
import { itemSchema, itemUpdateSchema, parse } from "../lib/validate.js";
import { verifyVendor } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();
router.use(...verifyVendor);

// pending + approved count as "active" for the free plan limit
async function checkLimit(user: AuthUser, skipId?: ObjectId) {
  if (user.isPremium) return;
  const filter: Record<string, unknown> = { vendorId: user._id, status: { $in: ["pending", "approved"] } };
  if (skipId) filter._id = { $ne: skipId };
  const active = await (await itemsCol()).countDocuments(filter);
  if (active >= FREE_ITEM_LIMIT) {
    throw new HttpError(
      403,
      `Free plan allows only ${FREE_ITEM_LIMIT} active items. Upgrade to Premium for unlimited items.`,
      "LIMIT",
    );
  }
}

// make sure the item belongs to this vendor, otherwise 403
async function ownItem(user: AuthUser, rawId: unknown) {
  const _id = toId(rawId, "menu item id");
  const item = await (await itemsCol()).findOne({ _id });
  if (!item) throw new HttpError(404, "Menu item not found");
  if (!item.vendorId.equals(user._id)) throw new HttpError(403, "This item is not yours");
  return item;
}

router.get("/stats", async (req, res, next) => {
  try {
    const me = req.user!;
    const items = await itemsCol();
    const orders = await ordersCol();

    const since = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
    since.setHours(0, 0, 0, 0);

    const [totalItems, activeItems, pendingOrders, acceptedOrders, byStatus, last7] = await Promise.all([
      items.countDocuments({ vendorId: me._id }),
      items.countDocuments({ vendorId: me._id, status: { $in: ["pending", "approved"] } }),
      orders.countDocuments({ vendorId: me._id, status: "pending" }),
      orders.countDocuments({ vendorId: me._id, status: "accepted" }),
      items.aggregate<{ _id: string; count: number }>([
        { $match: { vendorId: me._id } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]).toArray(),
      orders.aggregate<{ _id: string; count: number }>([
        { $match: { vendorId: me._id, createdAt: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
      ]).toArray(),
    ]);

    // fill missing days with 0 so the chart has all 7 bars
    const ordersLast7Days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return { date: d, count: last7.find((x) => x._id === d)?.count ?? 0 };
    });

    res.json({
      totalItems,
      activeItems,
      pendingOrders,
      acceptedOrders,
      plan: me.isPremium ? "premium" : "free",
      expiresAt: me.doc.subscriptionExpiresAt ?? null,
      limit: me.isPremium ? null : FREE_ITEM_LIMIT,
      itemsByStatus: byStatus.map((s) => ({ status: s._id, count: s.count })),
      ordersLast7Days,
    });
  } catch (err) {
    next(err);
  }
});

router.get("/items", async (req, res, next) => {
  try {
    const items = await (await itemsCol()).find({ vendorId: req.user!._id }).sort({ createdAt: -1 }).toArray();
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

router.get("/items/:id", async (req, res, next) => {
  try {
    res.json({ item: await ownItem(req.user!, req.params.id) });
  } catch (err) {
    next(err);
  }
});

router.post("/items", async (req, res, next) => {
  try {
    const data = parse(itemSchema, req.body);
    await checkLimit(req.user!);
    const doc = {
      ...data,
      vendorId: req.user!._id,
      status: "pending" as const,
      wasApproved: false,
      createdAt: new Date(),
    };
    const { insertedId } = await (await itemsCol()).insertOne(doc);
    res.status(201).json({ item: { ...doc, _id: insertedId } });
  } catch (err) {
    next(err);
  }
});

router.patch("/items/:id", async (req, res, next) => {
  try {
    const item = await ownItem(req.user!, req.params.id);
    const data = parse(itemUpdateSchema, req.body);
    const updated = await (await itemsCol()).findOneAndUpdate(
      { _id: item._id },
      { $set: { ...data, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json({ item: updated });
  } catch (err) {
    next(err);
  }
});

// turn an item off / on without deleting it
router.patch("/items/:id/availability", async (req, res, next) => {
  try {
    const item = await ownItem(req.user!, req.params.id);
    const { available } = parse(z.object({ available: z.boolean() }), req.body);

    if (item.status === "rejected") throw new HttpError(400, "Rejected items can't be turned on");

    let status = item.status;
    if (!available) status = "inactive";
    else if (item.status === "inactive") {
      await checkLimit(req.user!, item._id);
      // if admin approved it before, it goes straight back live
      status = item.wasApproved ? "approved" : "pending";
    }

    const updated = await (await itemsCol()).findOneAndUpdate(
      { _id: item._id },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json({ item: updated });
  } catch (err) {
    next(err);
  }
});

router.delete("/items/:id", async (req, res, next) => {
  try {
    const item = await ownItem(req.user!, req.params.id);
    await (await itemsCol()).deleteOne({ _id: item._id });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get("/orders", async (req, res, next) => {
  try {
    const match: Record<string, unknown> = { vendorId: req.user!._id };
    const status = req.query.status;
    if (typeof status === "string" && status !== "all") match.status = status;
    const orders = await (await ordersCol())
      .aggregate([{ $match: match }, { $sort: { createdAt: -1 } }, ...customerLookup, ...itemLookup])
      .toArray();
    res.json({ orders });
  } catch (err) {
    next(err);
  }
});

// accept or reject, only once and only while pending
router.patch("/orders/:id", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "order id");
    const { status } = parse(z.object({ status: z.enum(["accepted", "rejected"]) }), req.body);
    const orders = await ordersCol();

    const order = await orders.findOne({ _id });
    if (!order) throw new HttpError(404, "Order not found");
    if (!order.vendorId.equals(req.user!._id)) throw new HttpError(403, "This order is not for your shop");
    if (order.status !== "pending") throw new HttpError(409, `Order is already ${order.status}`);

    // status check in the filter too, so two quick clicks cant both win
    const updated = await orders.findOneAndUpdate(
      { _id, status: "pending" },
      { $set: { status }, $push: { statusHistory: { status, at: new Date() } } },
      { returnDocument: "after" },
    );
    if (!updated) throw new HttpError(409, "Order was already updated");
    res.json({ order: updated });
  } catch (err) {
    next(err);
  }
});

router.get("/transactions", async (req, res, next) => {
  try {
    const transactions = await (await txCol()).find({ vendorId: req.user!._id }).sort({ createdAt: -1 }).toArray();
    res.json({ transactions });
  } catch (err) {
    next(err);
  }
});

export default router;
