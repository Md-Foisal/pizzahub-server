import { Router } from "express";
import { itemsCol, ordersCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import { customerLookup, itemLookup, vendorLookup } from "../lib/shape.js";
import { orderSchema, parse } from "../lib/validate.js";
import { signedIn, verifyCustomer } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";
import { findCoupon, priceWithCoupon, releaseCoupon, useCoupon } from "./coupons.js";

const router = Router();

// place an order. customer, vendor and item all come from the server side
router.post("/", ...verifyCustomer, async (req, res, next) => {
  try {
    const me = req.user!;
    const data = parse(orderSchema, req.body);
    const itemId = toId(data.itemId, "menu item id");

    const item = await (await itemsCol()).findOne({ _id: itemId });
    if (!item || item.status !== "approved") {
      throw new HttpError(404, "This item is not available for order");
    }
    if (item.vendorId.equals(me._id)) throw new HttpError(403, "You can't order your own item");
    if (item.soldOutUntil && new Date(item.soldOutUntil).getTime() > Date.now()) {
      throw new HttpError(409, "This item is sold out for today");
    }

    const orders = await ordersCol();
    const dup = await orders.findOne({
      itemId,
      customerId: me._id,
      deliveryDate: data.deliveryDate,
      status: { $in: ["pending", "accepted"] },
    });
    if (dup) throw new HttpError(409, "You already have an active order for this item on that date");

    // the discount is always worked out here, never taken from the body
    const coupon = data.couponCode ? await findCoupon(item.vendorId, data.couponCode) : null;
    const { total } = priceWithCoupon(item.price, coupon?.percent ?? 0);

    const now = new Date();
    const doc = {
      itemId,
      vendorId: item.vendorId,
      customerId: me._id,
      deliveryDate: data.deliveryDate,
      deliveryAddress: data.deliveryAddress,
      message: data.message ?? "",
      price: item.price,
      total,
      couponCode: coupon?.code ?? null,
      discountPercent: coupon?.percent ?? 0,
      paymentMethod: data.paymentMethod,
      status: "pending" as const,
      statusHistory: [{ status: "pending" as const, at: now }],
      createdAt: now,
    };
    const { insertedId } = await orders.insertOne(doc);
    if (coupon) await useCoupon(item.vendorId, coupon._id);
    res.status(201).json({ order: { ...doc, _id: insertedId } });
  } catch (err) {
    next(err);
  }
});

router.get("/mine", ...verifyCustomer, async (req, res, next) => {
  try {
    const orders = await (await ordersCol())
      .aggregate([
        { $match: { customerId: req.user!._id } },
        { $sort: { createdAt: -1 } },
        ...itemLookup,
        ...vendorLookup,
      ])
      .toArray();
    res.json({ orders });
  } catch (err) {
    next(err);
  }
});

// one order, only for the customer who placed it, the shop, or admin
router.get("/:id", ...signedIn, async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "order id");
    const [order] = await (await ordersCol())
      .aggregate([{ $match: { _id } }, ...itemLookup, ...vendorLookup, ...customerLookup])
      .toArray();
    if (!order) throw new HttpError(404, "Order not found");

    const me = req.user!;
    const allowed =
      me.role === "admin" || me._id.equals(order.customerId) || me._id.equals(order.vendorId);
    if (!allowed) throw new HttpError(403, "You can't view this order");
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

router.patch("/:id/cancel", ...verifyCustomer, async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "order id");
    const orders = await ordersCol();
    const order = await orders.findOne({ _id });
    if (!order) throw new HttpError(404, "Order not found");
    if (!order.customerId.equals(req.user!._id)) throw new HttpError(403, "This is not your order");
    if (order.status !== "pending") throw new HttpError(409, `Can't cancel, order is already ${order.status}`);

    const updated = await orders.findOneAndUpdate(
      { _id, status: "pending" },
      { $set: { status: "cancelled" }, $push: { statusHistory: { status: "cancelled", at: new Date() } } },
      { returnDocument: "after" },
    );
    if (!updated) throw new HttpError(409, "Order was already updated");
    if (updated.couponCode) await releaseCoupon(updated.vendorId, updated.couponCode);
    res.json({ order: updated });
  } catch (err) {
    next(err);
  }
});

export default router;
