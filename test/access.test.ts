import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { orderFor, pizza, startApi, type Api } from "./setup.js";

let api: Api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const PRIVATE = ["/api/admin/stats", "/api/vendor/stats", "/api/customer/stats", "/api/orders/mine", "/api/users/me", "/api/favorites"];

describe("401 without a good token", () => {
  test("no token or a broken one", async () => {
    for (const path of PRIVATE) {
      assert.equal((await api.request("GET", path)).status, 401, path);
      assert.equal((await api.request("GET", path, { token: "x.y.z" })).status, 401, path);
    }
  });

  test("expired, from another issuer, or for a user that's gone", async () => {
    const customer = await api.as("customer");
    const get = (token: string) => api.request("GET", "/api/users/me", { token });
    assert.equal((await get(await api.token(customer.id, { expires: "-1m" }))).status, 401);
    assert.equal((await get(await api.token(customer.id, { issuer: "https://somewhere.else" }))).status, 401);
    assert.equal((await get(await api.token("64b7f0c2a1b2c3d4e5f60718"))).status, 401);
  });
});

describe("403 for the wrong role", () => {
  test("each role only reaches its own routes", async () => {
    const routes = { customer: "/api/customer/stats", vendor: "/api/vendor/stats", admin: "/api/admin/stats" } as const;
    for (const role of ["customer", "vendor", "admin"] as const) {
      const user = await api.as(role);
      for (const [owner, path] of Object.entries(routes)) {
        assert.equal((await user.get(path)).status, owner === role ? 200 : 403, `${role} -> ${path}`);
      }
    }
  });

  test("vendors can't order", async () => {
    const vendor = await api.as("vendor");
    const itemId = await api.addItem((await api.as("vendor"))._id);
    assert.equal((await vendor.post("/api/orders", orderFor(itemId))).status, 403);
  });

  test("nobody can give themselves a role or a plan", async () => {
    const customer = await api.as("customer");
    const res = await customer.patch("/api/users/me", { name: "New Name", role: "admin", subscriptionPlan: "premium" });
    assert.equal(res.body.user.name, "New Name");
    assert.equal(res.body.user.role, "customer");
    assert.equal(res.body.user.subscriptionPlan, "free");
  });

  test("blocking works right away, even with a token that's still valid", async () => {
    const admin = await api.as("admin");
    const customer = await api.as("customer");
    assert.equal((await customer.get("/api/orders/mine")).status, 200);

    assert.equal((await admin.patch(`/api/admin/users/${customer.id}/block`, { blocked: true })).status, 200);
    const res = await customer.get("/api/orders/mine");
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "BLOCKED");
  });

  test("vendors can't edit each other's items", async () => {
    const owner = await api.as("vendor");
    const other = await api.as("vendor");
    const itemId = await api.addItem(owner._id);
    assert.equal((await other.patch(`/api/vendor/items/${itemId}`, { price: 1 })).status, 403);
    assert.equal((await other.delete(`/api/vendor/items/${itemId}`)).status, 403);
  });
});

describe("free plan", () => {
  test("stops at 3 active items", async () => {
    const vendor = await api.as("vendor");
    for (let i = 0; i < 3; i++) assert.equal((await vendor.post("/api/vendor/items", pizza)).status, 201);

    const fourth = await vendor.post("/api/vendor/items", pizza);
    assert.equal(fourth.status, 403);
    assert.equal(fourth.body.code, "LIMIT");
  });

  test("hiding one makes room, but it can't be turned back on over the limit", async () => {
    const vendor = await api.as("vendor");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await api.addItem(vendor._id));

    await vendor.patch(`/api/vendor/items/${ids[0]}/availability`, { available: false });
    assert.equal((await vendor.post("/api/vendor/items", pizza)).status, 201);
    assert.equal((await vendor.patch(`/api/vendor/items/${ids[0]}/availability`, { available: true })).status, 403);
  });

  test("premium has no limit, expired premium does", async () => {
    const premium = await api.as("vendor", { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() + 60_000) });
    const expired = await api.as("vendor", { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() - 60_000) });
    for (const vendor of [premium, expired]) {
      for (let i = 0; i < 3; i++) await api.addItem(vendor._id);
    }
    assert.equal((await premium.post("/api/vendor/items", pizza)).status, 201);
    assert.equal((await expired.post("/api/vendor/items", pizza)).status, 403);
  });
});
