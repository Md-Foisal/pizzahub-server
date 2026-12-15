import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { orderFor, startApi, type Api } from "./setup.js";

let api: Api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const review = { rating: 4, comment: "Good crust" };

test("a review needs an accepted order first", async () => {
  const vendor = await api.as("vendor");
  const customer = await api.as("customer");
  const itemId = await api.addItem(vendor._id);

  assert.equal((await customer.post(`/api/reviews/${itemId}`, review)).status, 403);

  const { body } = await customer.post("/api/orders", orderFor(itemId));
  assert.equal((await customer.post(`/api/reviews/${itemId}`, review)).status, 403, "pending is not enough");

  await vendor.patch(`/api/vendor/orders/${body.order._id}`, { status: "accepted" });
  const saved = await customer.post(`/api/reviews/${itemId}`, review);
  assert.equal(saved.status, 201);
  assert.equal(saved.body.ratingAvg, 4);
  assert.equal(saved.body.review.customerId, undefined);

  assert.equal((await customer.post(`/api/reviews/${itemId}`, review)).status, 409, "one review per item");
});

test("a rejected order doesn't count", async () => {
  const vendor = await api.as("vendor");
  const customer = await api.as("customer");
  const itemId = await api.addItem(vendor._id);
  const { body } = await customer.post("/api/orders", orderFor(itemId));
  await vendor.patch(`/api/vendor/orders/${body.order._id}`, { status: "rejected" });
  assert.equal((await customer.post(`/api/reviews/${itemId}`, review)).status, 403);
});

test("only the item's own vendor can reply", async () => {
  const vendor = await api.as("vendor");
  const other = await api.as("vendor");
  const customer = await api.as("customer");
  const itemId = await api.addItem(vendor._id);
  const { body } = await customer.post("/api/orders", orderFor(itemId));
  await vendor.patch(`/api/vendor/orders/${body.order._id}`, { status: "accepted" });
  const saved = await customer.post(`/api/reviews/${itemId}`, review);

  const path = `/api/reviews/${itemId}/${saved.body.review._id}/reply`;
  assert.equal((await other.patch(path, { reply: "Not my pizza" })).status, 403);
  assert.equal((await vendor.patch(path, { reply: "Thank you!" })).status, 200);

  const list = await api.request("GET", `/api/reviews/${itemId}`);
  assert.equal(list.body.reviews[0].reply.text, "Thank you!");
});
