import { Router } from "express";
import { ObjectId } from "mongodb";
import { itemsCol, ordersCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import type { AuthUser, ReviewDoc } from "../lib/types.js";
import { parse, reviewSchema } from "../lib/validate.js";
import { signedIn, verifyCustomer } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

// reviews are embedded in menuItems.reviews, no separate collection.
//   GET  /api/reviews/:itemId              public list + avg + count
//   GET  /api/reviews/:itemId/eligibility  signed in, can this user post a review
//   POST /api/reviews/:itemId              customer with an accepted order, one per item
const router = Router();

async function findItem(itemId: ObjectId) {
  const item = await (await itemsCol()).findOne(
    { _id: itemId, status: "approved" },
    { projection: { reviews: 1, ratingAvg: 1, ratingCount: 1 } },
  );
  if (!item) throw new HttpError(404, "Menu item not found or not available");
  return item;
}

// why a user can or can't review, the client shows the reason as a hint
async function eligibility(user: AuthUser, itemId: ObjectId, reviews: ReviewDoc[] = []) {
  if (user.role !== "customer") return { canReview: false, reason: "Only customer accounts can write reviews" };
  if (reviews.some((r) => r.customerId.equals(user._id))) {
    return { canReview: false, alreadyReviewed: true, reason: "You already reviewed this item" };
  }
  const order = await (await ordersCol()).findOne({ itemId, customerId: user._id, status: "accepted" });
  if (!order) return { canReview: false, reason: "You can review after your order is accepted" };
  return { canReview: true };
}

router.get("/:itemId", async (req, res, next) => {
  try {
    const item = await findItem(toId(req.params.itemId, "menu item id"));
    // customerId stays on the server, the public only sees name and photo
    const reviews = [...(item.reviews ?? [])]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((r) => ({ _id: r._id, name: r.name, image: r.image ?? null, rating: r.rating, comment: r.comment, createdAt: r.createdAt }));
    res.json({ reviews, ratingAvg: item.ratingAvg ?? 0, ratingCount: item.ratingCount ?? 0 });
  } catch (err) {
    next(err);
  }
});

router.get("/:itemId/eligibility", ...signedIn, async (req, res, next) => {
  try {
    const itemId = toId(req.params.itemId, "menu item id");
    const item = await findItem(itemId);
    res.json(await eligibility(req.user!, itemId, item.reviews));
  } catch (err) {
    next(err);
  }
});

router.post("/:itemId", ...verifyCustomer, async (req, res, next) => {
  try {
    const me = req.user!;
    const itemId = toId(req.params.itemId, "menu item id");
    const data = parse(reviewSchema, req.body);
    const item = await findItem(itemId);

    const check = await eligibility(me, itemId, item.reviews);
    if (!check.canReview) throw new HttpError(check.alreadyReviewed ? 409 : 403, check.reason!);

    const review: ReviewDoc = {
      _id: new ObjectId(),
      customerId: me._id,
      name: me.name,
      image: me.image ?? null,
      rating: data.rating,
      comment: data.comment,
      createdAt: new Date(),
    };

    const items = await itemsCol();
    // the filter blocks a double post if two requests race each other
    const pushed = await items.updateOne(
      { _id: itemId, "reviews.customerId": { $ne: me._id } },
      { $push: { reviews: review } },
    );
    if (!pushed.modifiedCount) throw new HttpError(409, "You already reviewed this item");

    // recount from the array itself so avg and count never drift
    await items.updateOne({ _id: itemId }, [
      {
        $set: {
          ratingCount: { $size: "$reviews" },
          ratingAvg: { $round: [{ $avg: "$reviews.rating" }, 1] },
        },
      },
    ]);
    const fresh = await items.findOne({ _id: itemId }, { projection: { ratingAvg: 1, ratingCount: 1 } });

    const { customerId: _hidden, ...publicReview } = review;
    res.status(201).json({ review: publicReview, ratingAvg: fresh?.ratingAvg ?? data.rating, ratingCount: fresh?.ratingCount ?? 1 });
  } catch (err) {
    next(err);
  }
});

export default router;
