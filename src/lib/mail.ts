import { waitUntil } from "@vercel/functions";
import nodemailer from "nodemailer";
import { config } from "./config.js";
import { itemsCol, usersCol } from "./db.js";
import type { OrderDoc } from "./types.js";

// without the smtp keys everything else works, there are just no emails
const { host, port, user, pass } = config.smtp;
const transport = user && pass
  ? nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 })
  : null;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

interface Details {
  customer: string;
  item: string;
  shop: string;
}

export function orderEmail(order: OrderDoc, { customer, item, shop }: Details) {
  const accepted = order.status === "accepted";
  const cash = order.paymentMethod === "cash";
  const total = `$${(order.total ?? order.price ?? 0).toFixed(2)}`;
  const first = customer.split(" ")[0] || "there";
  const link = accepted ? `${config.clientUrl}/dashboard/customer/orders/${order._id}` : `${config.clientUrl}/menu`;
  const button = accepted ? "See your order" : "Find another pizza";

  const subject = accepted ? `${shop} accepted your order` : `${shop} couldn't take your order`;
  const intro = accepted
    ? `${shop} said yes. Your ${item} is booked for ${longDate(order.deliveryDate)}.`
    : `Sorry, ${shop} can't make your ${item} for ${longDate(order.deliveryDate)}.`;
  const payment = accepted
    ? cash ? `${total}, cash on delivery` : `${total}, demo card`
    : cash ? "Nothing to pay" : "Nothing was charged";

  const rows: [string, string][] = [
    ["Order", `#${String(order._id).slice(-6).toUpperCase()}`],
    ["Item", item],
    ["Delivery", longDate(order.deliveryDate)],
    ["Address", order.deliveryAddress],
    ["Payment", payment],
  ];

  const text = [`Hi ${first},`, "", intro, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `${button}: ${link}`, "", "PizzaHub"].join("\n");

  // tables and inline styles, mail apps ignore most of css
  const ink = accepted ? "#2f6b3a" : "#b3261e";
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#f6ecd9;font-family:Arial,Helvetica,sans-serif;color:#3b2a22">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fffdf8;border:1px solid #e6d8bf">
<tr><td style="padding:24px 28px 16px;border-bottom:2px dashed #dccbad">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="font-size:20px;font-weight:bold">Pizza<span style="color:#c8321f">Hub</span></td>
<td align="right"><span style="display:inline-block;border:2px solid ${ink};color:${ink};padding:4px 10px;font-size:13px;font-weight:bold;letter-spacing:1px">${accepted ? "ACCEPTED" : "REJECTED"}</span></td>
</tr></table></td></tr>
<tr><td style="padding:24px 28px 8px;font-size:16px;line-height:1.5">Hi ${escapeHtml(first)},<br><br>${escapeHtml(intro)}</td></tr>
<tr><td style="padding:8px 28px 20px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:'Courier New',Courier,monospace;font-size:14px;line-height:1.5;border-top:1px solid #3b2a22;border-bottom:1px solid #3b2a22">
${rows.map(([k, v]) => `<tr><td width="90" valign="top" style="padding:6px 0;color:#7a675b">${k}</td><td style="padding:6px 0;font-weight:bold">${escapeHtml(v)}</td></tr>`).join("\n")}
</table></td></tr>
<tr><td style="padding:0 28px 28px"><a href="${link}" style="display:inline-block;background:#c8321f;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:11px 18px;border-radius:4px">${button}</a></td></tr>
</table>
<p style="font-size:12px;color:#7a675b;margin:16px 0 0">You got this because you ordered on PizzaHub.</p>
</td></tr></table></body></html>`;

  return { subject, text, html };
}

async function sendOrderEmail(order: OrderDoc) {
  const users = await usersCol();
  const [customer, shop, item] = await Promise.all([
    users.findOne({ _id: order.customerId }),
    users.findOne({ _id: order.vendorId }),
    (await itemsCol()).findOne({ _id: order.itemId }),
  ]);
  // the demo accounts end in .demo, that's not a real domain so it would only bounce
  if (!customer?.email || customer.email.endsWith(".demo")) return;

  const mail = orderEmail(order, {
    customer: customer.name ?? "",
    item: item?.itemName ?? "order",
    shop: shop?.businessName || shop?.name || "The shop",
  });
  await transport!.sendMail({ from: { name: "PizzaHub", address: user }, to: customer.email, ...mail });
}

// the vendor doesn't wait for the mail, and a mail that fails never breaks the order.
// waitUntil keeps the vercel function awake until it's sent
export function notifyCustomer(order: OrderDoc) {
  if (!transport) return;
  waitUntil(sendOrderEmail(order).catch((err) => console.error("order email failed", err instanceof Error ? err.message : err)));
}
