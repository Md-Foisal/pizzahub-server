// gives admin role to an existing account.
// sign up normally first, then: npm run make-admin -- someone@mail.com
import { MongoClient } from "mongodb";
import { config } from "../src/lib/config.js";

const email = process.argv[2];
if (!email) {
  console.log("usage: npm run make-admin -- <email>");
  process.exit(1);
}

const client = await new MongoClient(config.mongoUri).connect();
const result = await client
  .db(config.dbName)
  .collection("user")
  .updateOne({ email: email.toLowerCase() }, { $set: { role: "admin", roleLocked: true, isBlocked: false } });

console.log(result.matchedCount ? `${email} is admin now` : `no user with email ${email}`);
await client.close();
