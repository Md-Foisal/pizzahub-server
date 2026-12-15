import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import Stripe from "stripe";
import { startApi, WEBHOOK_SECRET, type Api } from "./setup.js";

// 20 at a time, opening hundreds of sockets at once makes fetch give up on some machines
async function many<T>(count: number, run: () => Promise<T>) {
  const results: T[] = [];
  while (results.length < count) {
    results.push(...(await Promise.all(Array.from({ length: Math.min(20, count - results.length) }, run))));
  }
  return results;
}

let api: Api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

describe("headers", () => {
  test("security headers are on, express doesn't introduce itself", async () => {
    const { headers } = await api.request("GET", "/");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.match(headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.ok(headers.get("strict-transport-security"));
    assert.equal(headers.get("x-powered-by"), null);
  });

  test("the site can call the api, other origins can't", async () => {
    const preflight = (origin: string) =>
      api.request("OPTIONS", "/api/orders", {
        headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type" },
      });

    const ours = await preflight(api.clientUrl);
    assert.equal(ours.status, 204);
    assert.equal(ours.headers.get("access-control-allow-origin"), api.clientUrl);
    assert.match(ours.headers.get("access-control-allow-headers") ?? "", /authorization/);

    const theirs = await preflight("https://somewhere.else");
    assert.equal(theirs.headers.get("access-control-allow-origin"), null);
  });
});

describe("rate limit", () => {
  const from = (ip: string) => ({ "x-forwarded-for": ip, origin: api.clientUrl });

  test("300 calls a minute from one ip, others keep working", async () => {
    const first = await many(300, () => api.request("GET", "/api/nothing", { headers: from("20.0.0.1") }));
    assert.ok(first.every((r) => r.status === 404));

    const blocked = await api.request("GET", "/api/nothing", { headers: from("20.0.0.1") });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, "RATE_LIMIT");
    assert.ok(blocked.headers.get("retry-after"));
    // without this the browser would hide the message behind a cors error
    assert.equal(blocked.headers.get("access-control-allow-origin"), api.clientUrl);

    assert.equal((await api.request("GET", "/api/nothing", { headers: from("20.0.0.2") })).status, 404);
  });

  test("writes stop at 100, reading still works", async () => {
    const post = () => api.request("POST", "/api/orders", { body: {}, headers: from("20.0.0.3") });
    const first = await many(100, post);
    assert.ok(first.every((r) => r.status === 401));
    assert.equal((await post()).status, 429);
    assert.equal((await api.request("GET", "/api/nothing", { headers: from("20.0.0.3") })).status, 404);
  });

  test("checkout stops at 10", async () => {
    const post = () => api.request("POST", "/api/payments/checkout", { body: {}, headers: from("20.0.0.4") });
    for (let i = 0; i < 10; i++) assert.equal((await post()).status, 401);
    assert.equal((await post()).status, 429);
  });
});

describe("stripe webhook", () => {
  const stripe = new Stripe("sk_test_fake");

  function send(payload: string, signature: string) {
    return fetch(`${api.url}/api/payments/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signature, "x-forwarded-for": "20.0.0.5" },
      body: payload,
    });
  }

  test("a signed event gets through on the raw body", async () => {
    const vendor = await api.as("vendor", { subscriptionPlan: "premium", stripeSubscriptionId: "sub_test" });
    // odd spacing on purpose, parsing and re-stringifying it would break the signature
    const payload = `{ "id": "evt_1",  "object": "event", "type": "customer.subscription.deleted",
      "data": { "object": { "id": "sub_test", "object": "subscription" } } }`;
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });

    assert.equal((await send(payload, signature)).status, 200);
    assert.equal((await api.users.findOne({ _id: vendor._id }))?.subscriptionPlan, "free");
  });

  test("a wrong signature is refused, and it's never rate limited", async (t) => {
    // the handler logs every bad signature, no need to see it 320 times
    t.mock.method(console, "error", () => {});
    const results = await many(320, async () => {
      const res = await send("{}", "t=1,v1=nope");
      await res.text();
      return res;
    });
    assert.ok(results.every((r) => r.status === 400));
  });
});
