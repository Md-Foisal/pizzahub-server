import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { itemsCol, ordersCol, usersCol } from "../lib/db.js";
import { toId } from "../lib/ids.js";
import type { AuthUser, ReviewDoc } from "../lib/types.js";
import { parse, reviewSchema } from "../lib/validate.js";
import { signedIn, verifyCustomer, verifyVendor } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

// reviews are embedded in menuItems.reviews, no separate collection.
//   GET  /api/reviews/:itemId              public list + avg + count
//   GET  /api/reviews/:itemId/eligibility  signed in, can this user post a review
//   POST /api/reviews/:itemId              customer with an accepted order, one per item
//   PATCH/DELETE /api/reviews/:itemId/:reviewId/reply   the item's vendor answers a review
const router = Router();

// a review can carry one public answer from the shop
type Reply = { text: string; createdAt: Date };
type WithReply = ReviewDoc & { reply?: Reply | null };

const replySchema = z.object({
  reply: z.string().trim().min(2, "Reply needs at least 2 characters").max(400, "Reply can be 400 characters max"),
});

async function findItem(itemId: ObjectId) {
  const item = await (await itemsCol()).findOne(
    { _id: itemId, status: "approved" },
    { projection: { vendorId: 1, reviews: 1, ratingAvg: 1, ratingCount: 1 } },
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
    const reviews = [...((item.reviews ?? []) as WithReply[])]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((r) => ({
        _id: r._id,
        name: r.name,
        image: r.image ?? null,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        reply: r.reply ?? null,
      }));
    // shop name for the "Reply from" label
    const vendor = await (await usersCol()).findOne({ _id: item.vendorId }, { projection: { name: 1, businessName: 1 } });
    const shop = vendor?.businessName || vendor?.name || "the shop";
    res.json({ reviews, ratingAvg: item.ratingAvg ?? 0, ratingCount: item.ratingCount ?? 0, shop });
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

// item must be this vendor's and the review must exist on it
async function vendorReview(vendorId: ObjectId, rawItemId: unknown, rawReviewId: unknown) {
  const itemId = toId(rawItemId, "menu item id");
  const reviewId = toId(rawReviewId, "review id");
  const item = await (await itemsCol()).findOne({ _id: itemId }, { projection: { vendorId: 1, reviews: 1 } });
  if (!item) throw new HttpError(404, "Menu item not found");
  if (!item.vendorId.equals(vendorId)) throw new HttpError(403, "This item is not yours");
  if (!(item.reviews ?? []).some((r) => r._id.equals(reviewId))) throw new HttpError(404, "Review not found");
  return { itemId, reviewId };
}

router.patch("/:itemId/:reviewId/reply", ...verifyVendor, async (req, res, next) => {
  try {
    const { itemId, reviewId } = await vendorReview(req.user!._id, req.params.itemId, req.params.reviewId);
    const { reply: text } = parse(replySchema, req.body);
    const reply: Reply = { text, createdAt: new Date() };
    await (await itemsCol()).updateOne({ _id: itemId, "reviews._id": reviewId }, { $set: { "reviews.$.reply": reply } as never });
    res.json({ reply });
  } catch (err) {
    next(err);
  }
});

router.delete("/:itemId/:reviewId/reply", ...verifyVendor, async (req, res, next) => {
  try {
    const { itemId, reviewId } = await vendorReview(req.user!._id, req.params.itemId, req.params.reviewId);
    await (await itemsCol()).updateOne({ _id: itemId, "reviews._id": reviewId }, { $unset: { "reviews.$.reply": "" } as never });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
