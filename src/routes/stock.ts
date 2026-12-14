import { Router } from "express";
import { itemsCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import { parse, stockSchema } from "../lib/validate.js";
import { verifyVendor } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

// /api/vendor/stock, the "sold out today" switch
const router = Router();
router.use(...verifyVendor);

// end of the current UTC day, so the item comes back on its own tomorrow
function endOfToday() {
  const d = new Date();
  d.setUTCHours(23, 59, 59, 999);
  return d;
}

router.patch("/:itemId", async (req, res, next) => {
  try {
    const _id = toId(req.params.itemId, "menu item id");
    const { soldOut } = parse(stockSchema, req.body);
    const items = await itemsCol();
    const item = await items.findOne({ _id });
    if (!item) throw new HttpError(404, "Menu item not found");
    if (!item.vendorId.equals(req.user!._id)) throw new HttpError(403, "This item is not yours");
    if (soldOut && item.status !== "approved") {
      throw new HttpError(409, "Only approved items can be marked sold out");
    }

    const update = soldOut ? { $set: { soldOutUntil: endOfToday() } } : { $unset: { soldOutUntil: "" as const } };
    const updated = await items.findOneAndUpdate({ _id }, update, { returnDocument: "after" });
    if (!updated) throw new HttpError(404, "Menu item not found");

    const until = updated.soldOutUntil ? new Date(updated.soldOutUntil) : null;
    res.json({ item: { ...updated, soldOut: !!until && until.getTime() > Date.now() } });
  } catch (err) {
    next(err);
  }
});

export default router;
