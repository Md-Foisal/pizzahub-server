import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import type { MenuItemDoc, UserDoc } from "../src/lib/types.js";

// starts the real express app against a throwaway mongo, and a tiny server that
// plays the next.js app by serving the public key on /api/auth/jwks.
// no .env and no real keys needed

export const WEBHOOK_SECRET = "whsec_only_for_tests";

const listen = (server: Server) =>
  new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

export async function startApi(env: Record<string, string> = {}) {
  const mongo = await MongoMemoryServer.create();
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "EdDSA" };

  const authServer = createServer((req, res) => {
    res.statusCode = req.url === "/api/auth/jwks" ? 200 : 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  const clientUrl = await listen(authServer);

  // has to happen before the app is imported, config reads these once.
  // dotenv doesn't overwrite them, so a local .env can't point the tests at a real db
  Object.assign(process.env, {
    MONGODB_URI: mongo.getUri(),
    DB_NAME: "pizzahub_test",
    CLIENT_URL: clientUrl,
    STRIPE_SECRET_KEY: "sk_test_fake",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    // empty so a local .env can't send real mail, the email test passes its own
    SMTP_USER: "",
    SMTP_PASS: "",
    ...env,
  });
  const { default: app } = await import("../src/app.js");
  const { closeDb } = await import("../src/lib/db.js");

  const apiServer = createServer(app);
  const url = await listen(apiServer);
  const mongoClient = await new MongoClient(mongo.getUri()).connect();
  const db = mongoClient.db("pizzahub_test");
  const users = db.collection<UserDoc>("user");
  const items = db.collection<MenuItemDoc>("menuItems");

  async function token(userId: string, options: { issuer?: string; expires?: string } = {}) {
    return new SignJWT({ id: userId })
      .setProtectedHeader({ alg: "EdDSA", kid: "test" })
      .setSubject(userId)
      .setIssuer(options.issuer ?? clientUrl)
      .setAudience(clientUrl)
      .setIssuedAt()
      .setExpirationTime(options.expires ?? "1h")
      .sign(privateKey);
  }

  // every call gets its own ip unless a test picks one, so the rate limit stays out of the way
  let calls = 0;
  async function request(method: string, path: string, options: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    calls += 1;
    const res = await fetch(url + path, {
      method,
      headers: {
        "x-forwarded-for": `10.0.${calls >> 8}.${calls & 255}`,
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
        ...options.headers,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = await res.json().catch(() => null);
    return { status: res.status, body, headers: res.headers };
  }

  // a saved user plus shortcuts to call the api as them
  async function as(role: "customer" | "vendor" | "admin", extra: Partial<UserDoc> = {}) {
    const _id = new ObjectId();
    const doc: UserDoc = { _id, name: `Test ${role}`, email: `${_id.toHexString()}@test.dev`, role, createdAt: new Date(), ...extra };
    await users.insertOne(doc);
    const t = await token(_id.toHexString());
    return {
      _id,
      id: _id.toHexString(),
      token: t,
      get: (path: string) => request("GET", path, { token: t }),
      post: (path: string, body: unknown = {}) => request("POST", path, { token: t, body }),
      patch: (path: string, body: unknown = {}) => request("PATCH", path, { token: t, body }),
      delete: (path: string) => request("DELETE", path, { token: t }),
    };
  }

  async function addItem(vendorId: ObjectId, extra: Partial<MenuItemDoc> = {}) {
    const doc: MenuItemDoc = { ...pizza, vendorId, status: "approved", wasApproved: true, createdAt: new Date(), ...extra };
    const { insertedId } = await items.insertOne(doc);
    return insertedId.toHexString();
  }

  async function stop() {
    await close(apiServer);
    await close(authServer);
    await mongoClient.close();
    await closeDb();
    await mongo.stop();
  }

  return { url, clientUrl, db, users, items, request, token, as, addItem, stop };
}

export type Api = Awaited<ReturnType<typeof startApi>>;

export const pizza = {
  itemName: "Margherita",
  category: "Classic Pizzas",
  description: "Tomato, mozzarella and basil",
  price: 20,
  location: "Soho, London",
  images: ["https://example.com/pizza.jpg"],
};

export const orderFor = (itemId: string, extra: Record<string, unknown> = {}) => ({
  itemId,
  deliveryDate: "2099-01-01",
  deliveryAddress: "12 Test Street",
  ...extra,
});
