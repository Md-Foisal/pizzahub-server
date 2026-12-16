# PizzaHub API

Backend for **PizzaHub**, a pizza ordering and delivery platform. Customers browse menus from local pizza shops and place orders, vendors (restaurants) publish menu items and handle orders, and an admin reviews items, manages users and watches the subscription payments.

- Live site: https://pizzahub-dhaka.vercel.app
- Demo video: https://youtu.be/xIaD8_WPDvQ
- Live API: https://pizzahub-dhaka-api.vercel.app
- Client repo: https://github.com/Md-Foisal/pizzahub-client
- Server repo: https://github.com/Md-Foisal/pizzahub-server

## How it fits together

```mermaid
flowchart LR
  client["Next.js client<br/>(signs the JWT)"]
  stripe[Stripe]
  db[(MongoDB)]

  subgraph here["this repo"]
    headers["security headers<br/>+ cors"] --> limit[rate limit] --> auth["JWT check,<br/>user from db"] --> role[role check] --> routes[routes]
    hook["webhook<br/>signature check"]
  end

  client -- "Bearer token" --> headers
  auth -. "public keys" .-> client
  routes --> db
  routes -- "checkout" --> stripe
  stripe -- "raw body" --> hook --> db
```

Public routes (menu, shops, reviews) skip the JWT and role steps.

## Features

- Public menu API with search, category / location filter, price sort and pagination
- JWT check on every private route (tokens are signed by Better Auth on the Next.js app, we verify them with its JWKS)
- Role based access for admin, vendor and customer. Role and blocked status are always read from the database, never from the request
- Vendors: create, edit, delete menu items, turn items on/off, accept or reject orders
- Free plan limit (3 active items), Premium is unlimited and gets featured on the home page
- Stripe Checkout subscription for Premium. Premium is turned on only from the verified webhook, not from the success redirect
- Customers: place orders (no duplicate active order for the same item + date), cancel pending ones, order status history for the timeline. They pay with a demo card or cash on delivery
- Admin: stats for charts, search/filter users, block/unblock, approve/reject/deactivate/delete menu items, read only transactions
- Security headers, and rate limits per IP (details below)
- Proper status codes: 400 validation, 401 no/invalid token, 403 wrong role/blocked/not owner, 404, 409 conflicts, 429 too many requests

## Extra features (beyond the assignment)

Added to make it more useful for real shop owners and their customers. All of them still use only the 4 business collections, nothing new was created.

| Feature | Endpoints | Notes |
|---|---|---|
| Favorites | `GET /api/favorites`, `POST` / `DELETE /api/favorites/:itemId` | customer only, saved as `favorites` on the user doc |
| Reviews and ratings | `GET /api/reviews/:itemId`, `GET /api/reviews/:itemId/eligibility`, `POST /api/reviews/:itemId` | only after an accepted order, one per customer per item, avg rating kept on the item |
| Review replies | `PATCH` / `DELETE /api/reviews/:itemId/:reviewId/reply`, `GET /api/vendor/reviews` | vendor can only reply on their own items (403 otherwise) |
| Sales report | `GET /api/vendor/report?days=7\|30\|90` | revenue counts accepted orders only |
| Coupons | `/api/vendor/coupons` (CRUD), `POST /api/coupons/check` | stored on the vendor's user doc, discount is worked out on the server again when the order is saved, a cancelled order gives the use back |
| Order emails | `PATCH /api/vendor/orders/:id` | the customer gets an email when the shop accepts or rejects. Sent over SMTP (`nodemailer`), needs `SMTP_USER` and `SMTP_PASS`. A failed email never breaks the order |
| Profile extras | `PATCH /api/users/me` | a cover (one of five tablecloths, one of four ready photos or an uploaded one), a delivery address for customers, a short intro for vendors. Role and plan are ignored here |
| Sold out today | `PATCH /api/vendor/stock/:itemId` | sets `soldOutUntil` to the end of the day, ordering it gives 409 |
| Restaurants | `GET /api/vendors`, `GET /api/vendors/:id` | public, no emails or private fields |

## Tech stack

Node.js, Express 5, TypeScript, MongoDB (native driver), Stripe, Vercel

npm packages: `express`, `cors`, `dotenv`, `mongodb`, `jose`, `zod`, `stripe`, `nodemailer`, `express-rate-limit` and dev: `typescript`, `tsx`, `mongodb-memory-server-core`, `@types/*`

## Collections

| collection | what's in it |
| --- | --- |
| `user` (Better Auth) | name, email, image, role, isBlocked, businessName, subscriptionPlan, subscriptionExpiresAt, and for the extras: favorites, coupons, cover, address, about |
| `menuItems` | vendorId, itemName, category, description, price, location, images, status, createdAt |
| `orders` | itemId, vendorId, customerId, deliveryDate, deliveryAddress, message, paymentMethod, status, statusHistory, createdAt |
| `transactions` | vendorId, plan, amount, currency, stripeSessionId, stripeSubscriptionId, status, createdAt |

## Run locally

```bash
git clone https://github.com/Md-Foisal/pizzahub-server.git
cd pizzahub-server
npm install
cp .env.example .env   # then fill the values
npm run dev            # http://localhost:5000
```

The client app has to run too (http://localhost:3000), because the JWT keys come from it.

To make someone admin: sign up normally, then `npm run make-admin -- their@email.com`.
Sample menu data: `IMGBB_API_KEY=xxx npm run seed -- vendor@email.com`.

Stripe webhook locally: `stripe listen --forward-to localhost:5000/api/payments/webhook` and put the `whsec_...` it prints in `.env`.

## Tests

```bash
npm run typecheck
npm test
```

The tests start the real app against an in-memory MongoDB and sign their own tokens, so they need no `.env` and can't touch a real database. The first run downloads MongoDB, after that it takes a few seconds. They cover:

- orders: no duplicates, cancel once, accept once (also when two clicks race each other)
- coupons: the server works out the discount, cancelling gives the use back
- access: 401 for missing, expired and foreign tokens, 403 for the wrong role, blocked users and other people's items
- the 3 item limit on the free plan
- reviews only after an accepted order
- order emails: one per decision, to the right customer (against a small fake mail server)
- security headers, CORS, rate limits and the Stripe webhook

GitHub Actions runs the typecheck, build and tests on every push.

## Environment variables

```
PORT
MONGODB_URI
DB_NAME
CLIENT_URL
STRIPE_SECRET_KEY
STRIPE_WEBHOOK_SECRET
PREMIUM_PRICE_CENTS
SMTP_USER                (optional, order emails)
SMTP_PASS                (optional, gmail app password)
```

## How the challenge parts work

**Search and sorting.** `GET /api/menu` takes query params:

- `search` - matched case-insensitive against item name, description, category and location (special characters are escaped first so the regex can't break)
- `category`, `location` - exact filters
- `sort` - `newest`, `price_asc` or `price_desc`
- `minPrice`, `maxPrice`, `page`, `limit`

Example: `/api/menu?search=chicken&category=Meat%20Lovers&sort=price_asc&page=1`

Everything runs in one aggregation with `$facet`, so the list and the total count come back together.

**JWT middleware flow.**

1. The client asks its own Better Auth route `/api/auth/token` for a short lived JWT (1 hour) and sends it as `Authorization: Bearer <token>`.
2. `verifyToken` checks the signature, issuer and audience against the client's JWKS (`/api/auth/jwks`). Missing, invalid or expired token = 401.
3. It loads the user from the `user` collection by the token's id and puts it on `req.user`. Role, blocked status and premium all come from here.
4. `notBlocked` returns 403 for blocked accounts.
5. `requireRole("admin" | "vendor" | "customer")` returns 403 for the wrong role. They're combined as `verifyAdmin`, `verifyVendor`, `verifyCustomer`.
6. Inside the routes we still check ownership (vendor can only touch their own items and orders, customer only their own orders) before any update or delete.

**Rate limits.** Counted per IP:

| what | limit |
|---|---|
| everything under `/api` | 300 a minute |
| anything that changes data | 100 a minute |
| starting a Stripe checkout | 10 in 10 minutes |

Going over gives a 429 with a `Retry-After` header. The Stripe webhook is never limited, it's already protected by its signature. The counters live in memory and Vercel can run more than one instance, each with its own count, so the real limit can be a bit higher than the table says. It's there to slow down scripts and coupon guessing, a strict limit would need a shared store like Redis.
