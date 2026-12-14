// fills the menu with sample items for the demo vendors.
// vendors must exist first (sign up as vendor on the site), then:
//   npm run seed -- vendor1@mail.com vendor2@mail.com
// images are copied to imgbb so every item image lives there
import { MongoClient, type ObjectId } from "mongodb";
import { config } from "../src/lib/config.js";

const emails = process.argv.slice(2);
const imgbbKey = process.env.IMGBB_API_KEY;
if (!emails.length || !imgbbKey) {
  console.log("usage: IMGBB_API_KEY=xxx npm run seed -- <vendor email> [more emails]");
  process.exit(1);
}

const photo = (id: string) => `https://images.unsplash.com/${id}?w=900&q=80&auto=format&fit=crop`;

type Sample = { itemName: string; category: string; description: string; price: number; location: string; photos: string[] };

const samples: Sample[] = [
  { itemName: "Margherita Classica", category: "Classic Pizzas", price: 9.5, location: "Brooklyn, New York",
    description: "San marzano tomato, fresh mozzarella, basil and a drizzle of olive oil on a thin, leopard spotted crust.",
    photos: ["photo-1574071318508-1cdbab80d002", "photo-1604068549290-dea0e4a305ca"] },
  { itemName: "Pepperoni Double Up", category: "Classic Pizzas", price: 12, location: "Soho, London",
    description: "Two layers of crispy cup pepperoni, mozzarella and our slow cooked tomato sauce. A crowd favourite.",
    photos: ["photo-1628840042765-356cda07504e", "photo-1534308983496-4fabb1a015ee"] },
  { itemName: "Garden Veggie Supreme", category: "Vegetarian Pizzas", price: 10.5, location: "Midtown, New York",
    description: "Bell peppers, mushrooms, olives, red onion and sweet corn on a garlic herb base with mozzarella.",
    photos: ["photo-1513104890138-7c749659a591", "photo-1571407970349-bc81e7e96d47"] },
  { itemName: "Paneer Tikka Pizza", category: "Vegetarian Pizzas", price: 11, location: "Shoreditch, London",
    description: "Tandoori spiced paneer, onion and capsicum with a mint yogurt swirl. Desi twist, mild heat.",
    photos: ["photo-1593560708920-61dd98c46a4e"] },
  { itemName: "Meat Feast Inferno", category: "Meat Lovers", price: 15, location: "Queens, New York",
    description: "Beef keema, chicken sausage, smoked beef and jalapenos. Big, loaded and a little bit spicy.",
    photos: ["photo-1565299624946-b28f40a0ae38", "photo-1595854341625-f33ee10dbf94"] },
  { itemName: "BBQ Chicken Ranch", category: "Meat Lovers", price: 13.5, location: "Camden, London",
    description: "Smoky bbq chicken, red onion and cheddar mozzarella mix, finished with cool ranch dressing.",
    photos: ["photo-1594007654729-407eedc4be65"] },
  { itemName: "Truffle Mushroom Bianca", category: "Specialty / Gourmet Pizzas", price: 17, location: "Midtown, New York",
    description: "White base pizza with wild mushrooms, truffle oil, parmesan and fresh thyme. No tomato sauce.",
    photos: ["photo-1600028068383-ea11a7a101f3", "photo-1590947132387-155cc02f3212"] },
  { itemName: "Hot Honey Soppressata", category: "Specialty / Gourmet Pizzas", price: 16, location: "Brooklyn, New York",
    description: "Spicy salami, fior di latte and chilli infused honey. Sweet heat on a 48 hour fermented dough.",
    photos: ["photo-1458642849426-cfb724f15ef7"] },
  { itemName: "Garlic Knots (8 pcs)", category: "Sides & Appetizers", price: 4.5, location: "Shoreditch, London",
    description: "Soft knots brushed with garlic butter and parsley, served with a small cup of marinara.",
    photos: ["photo-1619535860434-ba1d8fa12536"] },
  { itemName: "Loaded Potato Wedges", category: "Sides & Appetizers", price: 5, location: "Queens, New York",
    description: "Crispy seasoned wedges with melted cheese, spring onion and a side of sour cream.",
    photos: ["photo-1541592106381-b31e9677c0e5"] },
  { itemName: "Chocolate Lava Cake", category: "Beverages & Desserts", price: 4, location: "Soho, London",
    description: "Warm chocolate cake with a gooey center. Best eaten right after the pizza, trust us.",
    photos: ["photo-1606313564200-e75d5e30476c"] },
  { itemName: "Fresh Lemon Mint Cooler", category: "Beverages & Desserts", price: 2.5, location: "Camden, London",
    description: "Freshly squeezed lemon, mint leaves and a little sugar over ice. Cuts through the cheese.",
    photos: ["photo-1556679343-c7306c1976bc"] },
];

async function toImgbb(url: string): Promise<string> {
  const body = new FormData();
  body.append("key", imgbbKey!);
  body.append("image", url);
  const res = await fetch("https://api.imgbb.com/1/upload", { method: "POST", body });
  const data = (await res.json()) as { data?: { display_url?: string; url?: string } };
  const link = data.data?.display_url || data.data?.url;
  if (!link) throw new Error(`imgbb upload failed for ${url}`);
  return link;
}

const client = await new MongoClient(config.mongoUri).connect();
const db = client.db(config.dbName);
const vendors = await db
  .collection<{ _id: ObjectId; email: string }>("user")
  .find({ email: { $in: emails.map((e) => e.toLowerCase()) }, role: "vendor" })
  .toArray();

if (!vendors.length) {
  console.log("none of these emails are vendors");
  process.exit(1);
}

let n = 0;
for (const [i, s] of samples.entries()) {
  const vendor = vendors[i % vendors.length];
  const images = [];
  for (const p of s.photos) images.push(await toImgbb(photo(p)));
  const { photos: _photos, ...rest } = s;
  const created = new Date(Date.now() - (samples.length - i) * 3600_000);
  await db.collection("menuItems").insertOne({
    ...rest,
    images,
    vendorId: vendor._id,
    status: "approved",
    wasApproved: true,
    createdAt: created,
  });
  n++;
  console.log(`added ${s.itemName}`);
}

console.log(`done, ${n} items`);
await client.close();
