import { MongoClient, type Collection, type Db } from "mongodb";
import { config } from "./config.js";
import type { MenuItemDoc, OrderDoc, TransactionDoc, UserDoc } from "./types.js";

// one client per process, vercel functions reuse it between requests
let clientPromise: Promise<MongoClient> | null = null;
let indexesReady = false;

export async function getDb(): Promise<Db> {
  if (!clientPromise) {
    clientPromise = new MongoClient(config.mongoUri).connect().catch((err) => {
      // drop the failed promise so next request tries again
      clientPromise = null;
      throw err;
    });
  }
  const client = await clientPromise;
  const db = client.db(config.dbName);

  if (!indexesReady) {
    await Promise.all([
      db.collection("menuItems").createIndex({ status: 1, category: 1 }),
      db.collection("menuItems").createIndex({ vendorId: 1 }),
      db.collection("orders").createIndex({ customerId: 1 }),
      db.collection("orders").createIndex({ vendorId: 1, status: 1 }),
      db.collection("orders").createIndex({ itemId: 1, customerId: 1, deliveryDate: 1 }),
      db.collection("transactions").createIndex({ stripeSessionId: 1 }, { unique: true }),
    ]);
    indexesReady = true;
  }
  return db;
}

// only the tests need this, so node can exit when they're done
export async function closeDb() {
  await (await clientPromise)?.close();
  clientPromise = null;
  indexesReady = false;
}

export const usersCol = async (): Promise<Collection<UserDoc>> => (await getDb()).collection<UserDoc>("user");
export const itemsCol = async (): Promise<Collection<MenuItemDoc>> => (await getDb()).collection<MenuItemDoc>("menuItems");
export const ordersCol = async (): Promise<Collection<OrderDoc>> => (await getDb()).collection<OrderDoc>("orders");
export const txCol = async (): Promise<Collection<TransactionDoc>> =>
  (await getDb()).collection<TransactionDoc>("transactions");
