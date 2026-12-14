import { Router } from "express";
import type { Document } from "mongodb";
import { itemsCol, usersCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import { vendorLookup } from "../lib/shape.js";
import { verifyCustomer } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();
router.use(...verifyCustomer);

// same rule as the public menu: hide items whose vendor got blocked
const vendorOk: Document[] = [
  ...vendorLookup,
  { $match: { "vendor.isBlocked": { $ne: true } } },
  // reviews have their own endpoint, no need to send them (or reviewer ids) here
  { $project: { reviews: 0 } },
];

// GET /api/favorites -> saved items (only ones still on the menu) + their ids
router.get("/", async (req, res, next) => {
  try {
    const saved = req.user!.doc.favorites ?? [];
    if (!saved.length) return res.json({ items: [], ids: [] });

    const items = await (await itemsCol())
      .aggregate([{ $match: { _id: { $in: saved }, status: "approved" } }, ...vendorOk])
      .toArray();

    // keep the order they were saved in, newest first
    const order = new Map(saved.map((id, i) => [id.toHexString(), i]));
    items.sort((a, b) => (order.get(String(b._id)) ?? 0) - (order.get(String(a._id)) ?? 0));

    res.json({ items, ids: items.map((x) => String(x._id)) });
  } catch (err) {
    next(err);
  }
});

router.post("/:itemId", async (req, res, next) => {
  try {
    const _id = toId(req.params.itemId, "menu item id");
    const item = await (await itemsCol()).findOne({ _id, status: "approved" }, { projection: { _id: 1 } });
    if (!item) throw new HttpError(404, "Menu item not found or not available");

    await (await usersCol()).updateOne({ _id: req.user!._id }, { $addToSet: { favorites: _id } });
    res.json({ saved: true, itemId: String(_id) });
  } catch (err) {
    next(err);
  }
});

router.delete("/:itemId", async (req, res, next) => {
  try {
    const _id = toId(req.params.itemId, "menu item id");
    await (await usersCol()).updateOne({ _id: req.user!._id }, { $pull: { favorites: _id } });
    res.json({ saved: false, itemId: String(_id) });
  } catch (err) {
    next(err);
  }
});

export default router;
