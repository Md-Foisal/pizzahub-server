import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { orderFor, startApi, type Api } from "./setup.js";

let api: Api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

async function scene() {
  const vendor = await api.as("vendor");
  const customer = await api.as("customer");
  const itemId = await api.addItem(vendor._id);
  return { vendor, customer, itemId };
}

describe("placing an order", () => {
  test("saves it as pending with the price from the menu", async () => {
    const { vendor, customer, itemId } = await scene();
    const res = await customer.post("/api/orders", orderFor(itemId, { price: 1, total: 1, status: "accepted", customerId: vendor.id }));

    assert.equal(res.status, 201);
    assert.equal(res.body.order.status, "pending");
    assert.equal(res.body.order.total, 20);
    assert.equal(res.body.order.customerId, customer.id);
    assert.equal(res.body.order.vendorId, vendor.id);
  });

  test("keeps how the customer wants to pay", async () => {
    const { customer, itemId } = await scene();
    const cash = await customer.post("/api/orders", orderFor(itemId, { paymentMethod: "cash" }));
    assert.equal(cash.body.order.paymentMethod, "cash");

    // card when nothing is sent, anything else is refused
    const card = await customer.post("/api/orders", orderFor(itemId, { deliveryDate: "2099-01-02" }));
    assert.equal(card.body.order.paymentMethod, "card");
    const wrong = await customer.post("/api/orders", orderFor(itemId, { deliveryDate: "2099-01-03", paymentMethod: "free" }));
    assert.equal(wrong.status, 400);
  });

  test("same item on the same date is a duplicate, another date is fine", async () => {
    const { customer, itemId } = await scene();
    assert.equal((await customer.post("/api/orders", orderFor(itemId))).status, 201);
    assert.equal((await customer.post("/api/orders", orderFor(itemId))).status, 409);
    assert.equal((await customer.post("/api/orders", orderFor(itemId, { deliveryDate: "2099-01-02" }))).status, 201);

    // someone else can still order it for that day
    const other = await api.as("customer");
    assert.equal((await other.post("/api/orders", orderFor(itemId))).status, 201);
  });

  test("can order again after cancelling", async () => {
    const { customer, itemId } = await scene();
    const { body } = await customer.post("/api/orders", orderFor(itemId));
    await customer.patch(`/api/orders/${body.order._id}/cancel`);
    assert.equal((await customer.post("/api/orders", orderFor(itemId))).status, 201);
  });

  test("past dates, unapproved items and sold out items are refused", async () => {
    const { vendor, customer, itemId } = await scene();
    assert.equal((await customer.post("/api/orders", orderFor(itemId, { deliveryDate: "2020-01-01" }))).status, 400);

    const pending = await api.addItem(vendor._id, { status: "pending" });
    assert.equal((await customer.post("/api/orders", orderFor(pending))).status, 404);

    await vendor.patch(`/api/vendor/stock/${itemId}`, { soldOut: true });
    assert.equal((await customer.post("/api/orders", orderFor(itemId))).status, 409);
  });
});

describe("cancelling", () => {
  test("works once", async () => {
    const { customer, itemId } = await scene();
    const { body } = await customer.post("/api/orders", orderFor(itemId));
    const path = `/api/orders/${body.order._id}/cancel`;

    const first = await customer.patch(path);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.order.statusHistory.map((h: { status: string }) => h.status), ["pending", "cancelled"]);
    assert.equal((await customer.patch(path)).status, 409);
  });

  test("only by the customer who ordered, and not after the shop accepted", async () => {
    const { vendor, customer, itemId } = await scene();
    const { body } = await customer.post("/api/orders", orderFor(itemId));
    const path = `/api/orders/${body.order._id}/cancel`;

    const stranger = await api.as("customer");
    assert.equal((await stranger.patch(path)).status, 403);

    await vendor.patch(`/api/vendor/orders/${body.order._id}`, { status: "accepted" });
    assert.equal((await customer.patch(path)).status, 409);
  });
});

describe("accepting", () => {
  test("works once and can't be flipped later", async () => {
    const { vendor, customer, itemId } = await scene();
    const { body } = await customer.post("/api/orders", orderFor(itemId));
    const path = `/api/vendor/orders/${body.order._id}`;

    const first = await vendor.patch(path, { status: "accepted" });
    assert.equal(first.status, 200);
    assert.equal(first.body.order.status, "accepted");
    assert.equal((await vendor.patch(path, { status: "accepted" })).status, 409);
    assert.equal((await vendor.patch(path, { status: "rejected" })).status, 409);
  });

  test("two clicks at the same time, only one wins", async () => {
    const { vendor, customer, itemId } = await scene();
    const { body } = await customer.post("/api/orders", orderFor(itemId));
    const path = `/api/vendor/orders/${body.order._id}`;

    const results = await Promise.all([vendor.patch(path, { status: "accepted" }), vendor.patch(path, { status: "rejected" })]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  test("another shop can't touch or read the order", async () => {
    const { customer, itemId } = await scene();
    const { body } = await customer.post("/api/orders", orderFor(itemId));
    const other = await api.as("vendor");
    assert.equal((await other.patch(`/api/vendor/orders/${body.order._id}`, { status: "accepted" })).status, 403);
    assert.equal((await other.get(`/api/orders/${body.order._id}`)).status, 403);
  });
});
