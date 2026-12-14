import type { Request, Response } from "express";
import { Router } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { config } from "../lib/config.js";
import { txCol, usersCol } from "../lib/db.js";
import { verifyVendor } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();

// created lazily so the server still boots without a stripe key
let stripeClient: Stripe | null = null;
function getStripe(): Stripe {
  if (!config.stripeKey) throw new HttpError(503, "Payments are not configured");
  if (!stripeClient) stripeClient = new Stripe(config.stripeKey);
  return stripeClient;
}

// newer stripe api keeps the period end on the subscription item, older one on the subscription
function periodEnd(sub: Stripe.Subscription): Date {
  const s = sub as unknown as { current_period_end?: number; items?: { data?: { current_period_end?: number }[] } };
  const ts = s.current_period_end ?? s.items?.data?.[0]?.current_period_end;
  // fallback: one month from now
  return ts ? new Date(ts * 1000) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
}

function idOf(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  return (value as { id?: string }).id ?? null;
}

// invoice.subscription moved under parent.subscription_details in new api versions
function invoiceSubId(invoice: Stripe.Invoice): string | null {
  const inv = invoice as unknown as {
    subscription?: unknown;
    parent?: { subscription_details?: { subscription?: unknown } };
  };
  return idOf(inv.subscription) ?? idOf(inv.parent?.subscription_details?.subscription);
}

router.post("/checkout", ...verifyVendor, async (req, res, next) => {
  try {
    const stripe = getStripe();
    const me = req.user!;
    if (me.isPremium) throw new HttpError(409, "You are already on Premium");

    // vendor id always comes from the token, never from the body
    const vendorId = me.id;
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: config.premiumPriceCents,
            recurring: { interval: "month" },
            product_data: { name: "PizzaHub Premium" },
          },
        },
      ],
      ...(me.doc.stripeCustomerId ? { customer: me.doc.stripeCustomerId } : { customer_email: me.email }),
      client_reference_id: vendorId,
      metadata: { vendorId, plan: "premium" },
      subscription_data: { metadata: { vendorId } },
      success_url: `${config.clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${config.clientUrl}/payment/cancel`,
    });

    await (await txCol()).insertOne({
      vendorId: me._id,
      plan: "premium",
      amount: config.premiumPriceCents / 100,
      currency: "usd",
      stripeSessionId: session.id,
      stripeSubscriptionId: null,
      status: "pending",
      createdAt: new Date(),
    });

    res.json({ url: session.url });
  } catch (err) {
    next(err);
  }
});

// success page uses this to show a receipt. it does NOT turn on premium, the webhook does
router.get("/session/:id", ...verifyVendor, async (req, res, next) => {
  try {
    const stripe = getStripe();
    const id = String(req.params.id);
    if (!id.startsWith("cs_")) throw new HttpError(400, "Invalid session id");

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(id);
    } catch {
      throw new HttpError(404, "Payment session not found");
    }
    if (session.metadata?.vendorId !== req.user!.id) {
      throw new HttpError(403, "This payment belongs to another account");
    }
    res.json({
      status: session.status,
      paymentStatus: session.payment_status,
      plan: session.metadata?.plan ?? "premium",
      amount: (session.amount_total ?? config.premiumPriceCents) / 100,
    });
  } catch (err) {
    next(err);
  }
});

router.post("/cancel-subscription", ...verifyVendor, async (req, res, next) => {
  try {
    const stripe = getStripe();
    const subId = req.user!.doc.stripeSubscriptionId;
    if (!subId) throw new HttpError(400, "You don't have an active subscription");
    await stripe.subscriptions.cancel(subId);
    // plan goes back to free when stripe sends customer.subscription.deleted
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// mounted with express.raw in app.ts, stripe needs the exact raw body to check the signature
export async function webhookHandler(req: Request, res: Response) {
  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch {
    return res.status(503).json({ message: "Payments are not configured" });
  }

  let event: Stripe.Event;
  try {
    const sig = req.headers["stripe-signature"];
    if (!sig || !config.stripeWebhookSecret) throw new Error("missing signature");
    event = stripe.webhooks.constructEvent(req.body as Buffer, sig, config.stripeWebhookSecret);
  } catch (err) {
    console.error("webhook signature failed", (err as Error).message);
    return res.status(400).json({ message: "Webhook signature verification failed" });
  }

  try {
    const users = await usersCol();
    const tx = await txCol();

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        if (session.mode !== "subscription") break;
        const vendorId = session.metadata?.vendorId;
        const subId = idOf(session.subscription);
        if (!vendorId || !subId) break;

        const sub = await stripe.subscriptions.retrieve(subId);
        await tx.updateOne(
          { stripeSessionId: session.id },
          { $set: { status: "paid", stripeSubscriptionId: subId, updatedAt: new Date() } },
        );
        if (ObjectId.isValid(vendorId)) {
          await users.updateOne(
            { _id: new ObjectId(vendorId) },
            {
              $set: {
                subscriptionPlan: "premium",
                subscriptionExpiresAt: periodEnd(sub),
                stripeCustomerId: idOf(session.customer),
                stripeSubscriptionId: subId,
              },
            },
          );
        }
        break;
      }

      case "invoice.paid": {
        // monthly renewals push the expiry date forward
        const subId = invoiceSubId(event.data.object);
        if (!subId) break;
        const sub = await stripe.subscriptions.retrieve(subId);
        await users.updateOne(
          { stripeSubscriptionId: subId },
          { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: periodEnd(sub) } },
        );
        break;
      }

      case "invoice.payment_failed": {
        const subId = invoiceSubId(event.data.object);
        if (!subId) break;
        const latest = await tx.find({ stripeSubscriptionId: subId }).sort({ createdAt: -1 }).limit(1).next();
        if (latest) await tx.updateOne({ _id: latest._id }, { $set: { status: "failed", updatedAt: new Date() } });
        break;
      }

      case "customer.subscription.deleted": {
        const sub = event.data.object;
        await users.updateOne(
          { stripeSubscriptionId: sub.id },
          { $set: { subscriptionPlan: "free", subscriptionExpiresAt: new Date(), stripeSubscriptionId: null } },
        );
        break;
      }

      case "checkout.session.expired": {
        await tx.updateOne(
          { stripeSessionId: event.data.object.id, status: "pending" },
          { $set: { status: "expired", updatedAt: new Date() } },
        );
        break;
      }

      default:
        break;
    }
  } catch (err) {
    // log it but still answer 200, otherwise stripe keeps retrying forever
    console.error("webhook handling error", err);
  }

  res.json({ received: true });
}

export default router;
