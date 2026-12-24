// The database tests need a throwaway PostgreSQL: set TEST_DATABASE_URL to run them. The rest always run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";
import { createTracker, dropEmail, isDrop, readPrice } from "../tracker.js";

const pages = JSON.parse(readFileSync(new URL("pages/extract.json", import.meta.url), "utf8")).results;
const page = (id) => pages.find((p) => p.url.includes(id));
const read = (id) => readPrice(page(id).raw_content.replace(/\s+/g, " "), page(id).url, "₹", () => assert.fail("not used for Amazon"));

test("reads the item's own price from real Amazon pages, not the list price or other products", () => {
  assert.equal(read("B00N3L3XB6"), 999);
  assert.equal(read("B0B4RZ3XNP"), 949);
});
test("an Amazon page without a price gives none, rather than a price from another product", () => {
  assert.equal(read("B08K9QCKRT"), null);
});
test("other stores use the normal product page reader", () => {
  assert.equal(readPrice("text", "https://www.flipkart.com/x/p/itm1", "₹", () => 1920), 1920);
});
test("only a fall of 3% or more counts as a drop", () => {
  assert.equal(isDrop(1000, 970), true);
  assert.equal(isDrop(1000, 971), false);
  assert.equal(isDrop(1000, 1100), false);
  assert.equal(isDrop(null, 900), false);
});
test("the email escapes product names and warns about very big falls", () => {
  const drop = { title: "Bottle <b>1L</b>", url: "https://www.amazon.in/dp/B00N3L3XB6", platform: "amazon.in", was: "₹1,000", now: "₹400", percent: 60 };
  const mail = dropEmail([drop], "https://example.test/");
  assert.match(mail.subject, /is now ₹400/);
  assert.match(mail.html, /Bottle &lt;b&gt;1L/);
  assert.match(mail.text, /very big fall/);
  assert.match(mail.text, /https:\/\/example\.test\/#tracked/);
});

const databaseUrl = process.env.TEST_DATABASE_URL;
const dbTest = (name, fn) =>
  test(name, { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" }, async () => {
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query("DROP TABLE IF EXISTS prices, tracked");
    await admin.end();
    const s = { day: "2026-12-24", prices: {}, mails: [], fetches: 0, fetchFails: false, mailFails: false };
    const tracker = createTracker({
      databaseUrl,
      today: () => s.day,
      money: (v) => `₹${v}`,
      fetchPrices: async (items) => { s.fetches++; if (s.fetchFails) throw new Error("Tavily limit"); return new Map(items.map((i) => [i.url, s.prices[i.url] ?? null])); },
      sendEmail: async (m) => { if (s.mailFails) throw new Error("Resend error 500"); s.mails.push(m); },
    });
    const add = (url, price) => { s.prices[url] = price; return tracker.add({ url, title: `Product ${url}`, platform: "amazon.in", region: "India" }); };
    try { await fn(s, tracker, add); } finally { await tracker.close(); }
  });

dbTest("saves the first price, and tracking the same product twice keeps one copy", async (s, tracker, add) => {
  await add("a", 1000);
  const again = await add("a", 1000);
  assert.deepEqual(again.prices, [{ day: "2026-12-24", price: 1000 }]);
  assert.equal((await tracker.list()).length, 1);
  assert.equal(s.fetches, 1);
});
dbTest("checks each product once a day, and emails one drop once", async (s, tracker, add) => {
  await add("a", 1000);
  assert.equal((await tracker.check()).checked, 0); // already read today
  s.day = "2026-12-25"; s.prices.a = 899.5;
  const [one, two] = await Promise.all([tracker.check(), tracker.check()]);
  assert.deepEqual(one, { checked: 1, priced: 1, drops: 1, emailed: true });
  assert.deepEqual(two, one);
  assert.equal((await tracker.check()).checked, 0);
  assert.equal(s.mails.length, 1);
  assert.match(s.mails[0].text, /₹899.5 \(was ₹1000, down 10%\)/);
  s.day = "2026-12-26";
  assert.equal((await tracker.check()).drops, 0); // same low price, no second email
  assert.equal((await tracker.list())[0].prices.length, 3);
});
dbTest("a slow slide still gets an email, measured from the highest price since the last one", async (s, tracker, add) => {
  await add("a", 1000);
  for (const [day, price] of [["2026-12-25", 1100], ["2026-12-26", 1080], ["2026-12-27", 1060]]) { s.day = day; s.prices.a = price; await tracker.check(); }
  assert.equal(s.mails.length, 1);
  assert.match(s.mails[0].text, /was ₹1100/);
});
dbTest("a page with no price leaves a gap and never counts as a drop", async (s, tracker, add) => {
  await add("a", 1000);
  s.day = "2026-12-25"; s.prices.a = null;
  assert.deepEqual(await tracker.check(), { checked: 1, priced: 0, drops: 0, emailed: false });
  assert.equal((await tracker.list())[0].prices.length, 1);
});
dbTest("if the price lookup or the email fails, the next run tries again", async (s, tracker, add) => {
  await add("a", 1000);
  s.day = "2026-12-25"; s.prices.a = 800;
  s.fetchFails = true;
  await assert.rejects(tracker.check(), /Tavily limit/);
  s.fetchFails = false; s.mailFails = true;
  await assert.rejects(tracker.check(), /Resend/);
  s.mailFails = false;
  assert.deepEqual(await tracker.check(), { checked: 0, priced: 0, drops: 1, emailed: true });
});
dbTest("stopping deletes the product and its history", async (s, tracker, add) => {
  const item = await add("a", 1000);
  await tracker.remove(item.id);
  assert.deepEqual(await tracker.list(), []);
});
