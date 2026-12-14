import { Router } from "express";
import { ObjectId } from "mongodb";
import { itemsCol, usersCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import type { CouponDoc } from "../lib/types.js";
import { couponCheckSchema, couponSchema, parse } from "../lib/validate.js";
import { verifyCustomer, verifyVendor } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const cents = (n: number) => Math.round(n * 100) / 100;

export function priceWithCoupon(price: number, percent: number) {
  const discount = cents((price * percent) / 100);
  return { discount, total: cents(price - discount) };
}

// finds a usable coupon of this vendor or throws a readable error
export async function findCoupon(vendorId: ObjectId, rawCode: string): Promise<CouponDoc> {
  const code = rawCode.trim().toUpperCase();
  const vendor = await (await usersCol()).findOne({ _id: vendorId }, { projection: { coupons: 1 } });
  const coupon = vendor?.coupons?.find((c) => c.code === code);
  if (!coupon) throw new HttpError(404, "This coupon code doesn't exist for this shop");
  if (!coupon.active) throw new HttpError(400, "This coupon is not active right now");
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() <= Date.now()) {
    throw new HttpError(400, "This coupon has expired");
  }
  return coupon;
}

// counts one more use, called after an order is saved
export async function useCoupon(vendorId: ObjectId, couponId: ObjectId) {
  await (await usersCol()).updateOne(
    { _id: vendorId, "coupons._id": couponId },
    { $inc: { "coupons.$.uses": 1 } },
  );
}

// gives the use back when an order with this code gets cancelled
export async function releaseCoupon(vendorId: ObjectId, code: string) {
  await (await usersCol()).updateOne(
    { _id: vendorId, coupons: { $elemMatch: { code, uses: { $gt: 0 } } } },
    { $inc: { "coupons.$.uses": -1 } },
  );
}

// ---- vendor side: /api/vendor/coupons ----
export const vendorCouponsRouter = Router();
vendorCouponsRouter.use(...verifyVendor);

const sorted = (list: CouponDoc[] = []) =>
  [...list].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

vendorCouponsRouter.get("/", async (req, res) => {
  res.json({ coupons: sorted(req.user!.doc.coupons) });
});

vendorCouponsRouter.post("/", async (req, res, next) => {
  try {
    const data = parse(couponSchema, req.body);
    const me = req.user!;
    if (me.doc.coupons?.some((c) => c.code === data.code)) {
      throw new HttpError(409, "You already have a coupon with this code");
    }

    let expiresAt: Date | null = null;
    if (data.expiresAt) {
      // valid until the end of the picked day
      expiresAt = new Date(`${data.expiresAt}T23:59:59.999Z`);
      if (Number.isNaN(expiresAt.getTime())) throw new HttpError(400, "Pick a valid expiry date");
      if (expiresAt.getTime() <= Date.now()) throw new HttpError(400, "Expiry date can't be in the past");
    }

    const coupon: CouponDoc = {
      _id: new ObjectId(),
      code: data.code,
      percent: data.percent,
      active: true,
      expiresAt,
      uses: 0,
      createdAt: new Date(),
    };
    // the code filter keeps two fast requests from saving the same code twice
    const result = await (await usersCol()).updateOne(
      { _id: me._id, "coupons.code": { $ne: data.code } },
      { $push: { coupons: coupon } },
    );
    if (!result.modifiedCount) throw new HttpError(409, "You already have a coupon with this code");
    res.status(201).json({ coupon });
  } catch (err) {
    next(err);
  }
});

vendorCouponsRouter.patch("/:id", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "coupon id");
    const me = req.user!;
    const coupon = me.doc.coupons?.find((c) => c._id.equals(_id));
    if (!coupon) throw new HttpError(404, "Coupon not found");

    // body { active } sets it, empty body just flips it
    const active = typeof req.body?.active === "boolean" ? req.body.active : !coupon.active;
    await (await usersCol()).updateOne({ _id: me._id, "coupons._id": _id }, { $set: { "coupons.$.active": active } });
    res.json({ coupon: { ...coupon, active } });
  } catch (err) {
    next(err);
  }
});

vendorCouponsRouter.delete("/:id", async (req, res, next) => {
  try {
    const _id = toId(req.params.id, "coupon id");
    const result = await (await usersCol()).updateOne(
      { _id: req.user!._id, "coupons._id": _id },
      { $pull: { coupons: { _id } } },
    );
    if (!result.modifiedCount) throw new HttpError(404, "Coupon not found");
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- customer side: /api/coupons ----
const router = Router();

// preview only, the order route checks the code again on its own
router.post("/check", ...verifyCustomer, async (req, res, next) => {
  try {
    const data = parse(couponCheckSchema, req.body);
    const itemId = toId(data.itemId, "menu item id");
    const item = await (await itemsCol()).findOne({ _id: itemId, status: "approved" });
    if (!item) throw new HttpError(404, "This item is not available for order");

    const coupon = await findCoupon(item.vendorId, data.code);
    const { discount, total } = priceWithCoupon(item.price, coupon.percent);
    res.json({ valid: true, code: coupon.code, percent: coupon.percent, price: item.price, discount, total });
  } catch (err) {
    next(err);
  }
});

export default router;
