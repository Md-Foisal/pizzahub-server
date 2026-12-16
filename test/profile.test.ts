import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startApi, type Api } from "./setup.js";

let api: Api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

test("a cover is one of the tablecloths, a ready photo or a photo from our uploader", async () => {
  const customer = await api.as("customer");
  for (const cover of ["basil", "oven", "https://i.ibb.co/abc/table.jpg", null]) {
    const res = await customer.patch("/api/users/me", { cover });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.cover, cover);
  }
  for (const cover of ["velvet", "https://example.com/x.jpg", "javascript:alert(1)"]) {
    assert.equal((await customer.patch("/api/users/me", { cover })).status, 400);
  }
});

test("customers keep an address, vendors tell about the shop, not the other way round", async () => {
  const body = { address: "14 Camden High St", about: "Wood fired since 1998" };
  const customer = await (await api.as("customer")).patch("/api/users/me", body);
  assert.equal(customer.body.user.address, body.address);
  assert.equal(customer.body.user.about, "");

  const vendor = await api.as("vendor", { businessName: "Test Slice House" });
  const saved = await vendor.patch("/api/users/me", { ...body, cover: "kraft" });
  assert.equal(saved.body.user.address, "");

  const shop = (await api.request("GET", `/api/vendors/${vendor.id}`)).body.vendor;
  assert.equal(shop.about, body.about);
  assert.equal(shop.cover, "kraft");
  assert.equal(shop.address, undefined);
  assert.equal(shop.email, undefined);
});
