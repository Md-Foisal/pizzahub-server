import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { orderFor, startApi, type Api } from "./setup.js";

let api: Api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

type Coupon = { code: string; uses: number };

async function scene(percent = 25) {
  const vendor = await api.as("vendor");
  const customer = await api.as("customer");
  const itemId = await api.addItem(vendor._id);
  const made = await vendor.post("/api/vendor/coupons", { code: "SLICE25", percent });
  assert.equal(made.status, 201);
  const uses = async () =>
    (await vendor.get("/api/vendor/coupons")).body.coupons.find((c: Coupon) => c.code === "SLICE25").uses;
  return { vendor, customer, itemId, uses, couponId: made.body.coupon._id as string };
}

test("the discount is worked out on the server, whatever the browser sends", async () => {
  const { customer, itemId, uses } = await scene();
  const res = await customer.post(
    "/api/orders",
    orderFor(itemId, { couponCode: "slice25", total: 0.01, discountPercent: 99, price: 0.01 }),
  );

  assert.equal(res.status, 201);
  assert.equal(res.body.order.price, 20);
  assert.equal(res.body.order.discountPercent, 25);
  assert.equal(res.body.order.total, 15);
  assert.equal(await uses(), 1);
});

test("the preview shows the same total as the order", async () => {
  const { vendor, customer } = await scene(15);
  const itemId = await api.addItem(vendor._id, { price: 13.99 });
  const preview = await customer.post("/api/coupons/check", { itemId, code: "SLICE25" });
  const order = await customer.post("/api/orders", orderFor(itemId, { couponCode: "SLICE25" }));
  assert.equal(preview.body.total, 11.89);
  assert.equal(order.body.order.total, preview.body.total);
});

test("cancelling gives the use back, only once", async () => {
  const { customer, itemId, uses } = await scene();
  const { body } = await customer.post("/api/orders", orderFor(itemId, { couponCode: "SLICE25" }));
  assert.equal(await uses(), 1);

  await customer.patch(`/api/orders/${body.order._id}/cancel`);
  assert.equal(await uses(), 0);
  await customer.patch(`/api/orders/${body.order._id}/cancel`);
  assert.equal(await uses(), 0);
});

test("wrong, switched off, expired and other shops' codes don't work", async () => {
  const { vendor, customer, itemId, couponId } = await scene();
  assert.equal((await customer.post("/api/orders", orderFor(itemId, { couponCode: "NOPE99" }))).status, 404);

  const otherVendor = await api.as("vendor");
  const otherItem = await api.addItem(otherVendor._id);
  assert.equal((await customer.post("/api/orders", orderFor(otherItem, { couponCode: "SLICE25" }))).status, 404);

  await vendor.patch(`/api/vendor/coupons/${couponId}`, { active: false });
  assert.equal((await customer.post("/api/orders", orderFor(itemId, { couponCode: "SLICE25" }))).status, 400);

  await vendor.patch(`/api/vendor/coupons/${couponId}`, { active: true });
  await api.users.updateOne({ _id: vendor._id }, { $set: { "coupons.0.expiresAt": new Date("2020-01-01") } });
  assert.equal((await customer.post("/api/orders", orderFor(itemId, { couponCode: "SLICE25" }))).status, 400);
});

test("5-50% only, and no duplicate codes", async () => {
  const { vendor } = await scene();
  assert.equal((await vendor.post("/api/vendor/coupons", { code: "SLICE25", percent: 10 })).status, 409);
  assert.equal((await vendor.post("/api/vendor/coupons", { code: "BIG80", percent: 80 })).status, 400);
  assert.equal((await vendor.post("/api/vendor/coupons", { code: "TINY2", percent: 2 })).status, 400);
});
