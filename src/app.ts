import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config } from "./lib/config.js";
import { errorHandler, notFound } from "./middleware/errors.js";
import { apiLimit, checkoutLimit, writeLimit } from "./middleware/limits.js";
import adminRouter from "./routes/admin.js";
import couponsRouter, { vendorCouponsRouter } from "./routes/coupons.js";
import customerRouter from "./routes/customer.js";
import favoritesRouter from "./routes/favorites.js";
import menuRouter from "./routes/menu.js";
import ordersRouter from "./routes/orders.js";
import paymentsRouter, { webhookHandler } from "./routes/payments.js";
import reviewsRouter from "./routes/reviews.js";
import stockRouter from "./routes/stock.js";
import usersRouter from "./routes/users.js";
import vendorRouter from "./routes/vendor.js";
import vendorsRouter from "./routes/vendors.js";

const app = express();

// vercel sits in front, so the real visitor ip is in x-forwarded-for
app.set("trust proxy", 1);

app.use(
  helmet({
    // we only send json, so nothing should load or frame these responses
    contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    // the site is on another domain and has to be able to read the api
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);
app.use(cors({ origin: [config.clientUrl, "http://localhost:3000"], credentials: true }));
// stripe needs the raw body to check the signature, so this goes before express.json
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), webhookHandler);
// also after the webhook, stripe should never get a 429 from us
app.use("/api", apiLimit, writeLimit);
app.use("/api/payments/checkout", checkoutLimit);
app.use(express.json({ limit: "1mb" }));

app.get("/", (_req, res) => {
  res.json({ name: "PizzaHub API", status: "running" });
});

app.use("/api/menu", menuRouter);
app.use("/api/users", usersRouter);
// these two go before the main vendor router so its routes can't catch them
app.use("/api/vendor/coupons", vendorCouponsRouter);
app.use("/api/vendor/stock", stockRouter);
app.use("/api/vendor", vendorRouter);
app.use("/api/coupons", couponsRouter);
app.use("/api/vendors", vendorsRouter);
app.use("/api/customer", customerRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/favorites", favoritesRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/admin", adminRouter);
app.use("/api/reviews", reviewsRouter);

app.use(notFound);
app.use(errorHandler);

export default app;
