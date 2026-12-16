import assert from "node:assert/strict";
import { createServer, type AddressInfo, type Server } from "node:net";
import { after, before, test } from "node:test";
import { orderFor, startApi, type Api } from "./setup.js";

// just enough smtp to catch what the api sends
interface Mail {
  to: string;
  body: string;
}
const inbox: Mail[] = [];
let refuse = false;
let smtp: Server;
let api: Api;

function fakeSmtp() {
  return createServer((socket) => {
    let to = "";
    let data: string | null = null;
    let rest = "";
    socket.on("error", () => {});
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      rest += chunk.toString();
      let end;
      while ((end = rest.indexOf("\r\n")) >= 0) {
        const line = rest.slice(0, end);
        rest = rest.slice(end + 2);
        if (data !== null) {
          if (line === ".") {
            inbox.push({ to, body: data.replace(/=\n/g, "").replace(/=3D/g, "=") });
            data = null;
            socket.write("250 ok\r\n");
          } else data += line + "\n";
        } else if (/^EHLO/i.test(line)) socket.write("250-test\r\n250 AUTH PLAIN\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
        else if (/^RCPT/i.test(line)) {
          to = /<(.+)>/.exec(line)?.[1] ?? "";
          socket.write(refuse ? "550 no such user\r\n" : "250 ok\r\n");
        } else if (/^DATA/i.test(line)) {
          data = "";
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function nextMail() {
  for (let i = 0; i < 60 && !inbox.length; i++) await wait(50);
  const mail = inbox.shift();
  assert.ok(mail, "no email arrived");
  return mail;
}

before(async () => {
  smtp = fakeSmtp();
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  api = await startApi({
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String((smtp.address() as AddressInfo).port),
    SMTP_USER: "shop@example.com",
    SMTP_PASS: "only-for-tests",
  });
});
after(async () => {
  await api.stop();
  smtp.close();
});

async function order(email: string, extra: Record<string, unknown> = {}) {
  const vendor = await api.as("vendor", { businessName: "Tom & Jo <Pizza>" });
  const customer = await api.as("customer", { name: "Ana Silva", email });
  const itemId = await api.addItem(vendor._id);
  const { body } = await customer.post("/api/orders", orderFor(itemId, extra));
  return { vendor, customer, id: body.order._id as string };
}

test("accepting emails the customer once, with what to pay", async () => {
  const { vendor, id } = await order("ana@example.com", { paymentMethod: "cash" });
  assert.equal((await vendor.patch(`/api/vendor/orders/${id}`, { status: "accepted" })).status, 200);

  const mail = await nextMail();
  assert.equal(mail.to, "ana@example.com");
  assert.match(mail.body, /accepted your order/);
  assert.match(mail.body, /\$20\.00, cash on delivery/);
  assert.ok(mail.body.includes(`/dashboard/customer/orders/${id}`));
  // names come from users, they can't put html in the mail
  assert.ok(mail.body.includes("Tom &amp; Jo &lt;Pizza&gt;"));

  assert.equal((await vendor.patch(`/api/vendor/orders/${id}`, { status: "rejected" })).status, 409);
  await wait(200);
  assert.equal(inbox.length, 0);
});

test("rejecting says nothing was charged", async () => {
  const { vendor, id } = await order("ben@example.com");
  await vendor.patch(`/api/vendor/orders/${id}`, { status: "rejected" });
  const mail = await nextMail();
  assert.equal(mail.to, "ben@example.com");
  assert.match(mail.body, /Nothing was charged/);
});

test("demo accounts get no email", async () => {
  const { vendor, id } = await order("customer@pizzahub.demo");
  assert.equal((await vendor.patch(`/api/vendor/orders/${id}`, { status: "accepted" })).status, 200);
  await wait(300);
  assert.equal(inbox.length, 0);
});

test("the order still goes through when the email fails", async () => {
  refuse = true;
  const { vendor, customer, id } = await order("gone@example.com");
  assert.equal((await vendor.patch(`/api/vendor/orders/${id}`, { status: "accepted" })).status, 200);
  assert.equal((await customer.get(`/api/orders/${id}`)).body.order.status, "accepted");
  await wait(200);
});
