import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as L from "../links.js";
const { readPage, productUrl, pageKind, storeSearch } = L;

// server.js starts a server when imported, so load only its page readers.
const src = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const code = src.slice(src.indexOf("const num = (s)"), src.indexOf("// Sizes: "));
const { parseListingPage, parseProductPage } = new Function(...Object.keys(L), `${code}; return { parseListingPage, parseProductPage };`)(...Object.values(L));
const R = { symbol: "₹" };
const listings = (md, url, platform) => { const { text, links } = readPage(md, url); return parseListingPage(text, { url, platform }, R, links); };

const AMZ = "https://www.amazon.in/s?k=steel+bottle";
const FK = "https://www.flipkart.com/search?q=steel+bottle";

test("each Amazon search result gets its own product address", () => {
  const out = listings(`
[![Sponsored Ad - Milton Thermosteel Flip Lid Flask 1000 ml Silver](https://m.media-amazon.com/a_(1).jpg)](/sspa/click?ie=UTF8&url=%2FMilton-Flask%2Fdp%2FB0AAAAAAA1%2Fref%3Dsr_1_1)

## [Milton Thermosteel Flip Lid Flask 1000 ml Silver](/sspa/click?ie=UTF8&url=%2FMilton-Flask%2Fdp%2FB0AAAAAAA1%2Fref%3Dsr_1_1)

[4.2 4.2 out of 5 stars.](javascript:void(0)) [(841)](/Milton-Flask/dp/B0AAAAAAA1/ref=x#customerReviews)

[₹949.00 M.R.P: ₹1,249.00](/Milton-Flask/dp/B0AAAAAAA1/ref=y)

[Borosil Hydra Trek Steel Bottle 1 Litre (Vacuum)](/Borosil/dp/B0AAAAAAA2/ref=sr_1_2?keywords=x)

4.3 4.3 out of 5 stars. (3,400) **₹1,099.00** M.R.P: ₹1,499.00`, AMZ, "amazon.in");
  assert.deepEqual(out.map((l) => [l.price, l.url, l.direct]), [
    [949, "https://www.amazon.in/dp/B0AAAAAAA1", true],
    [1099, "https://www.amazon.in/dp/B0AAAAAAA2", true],
  ]);
  assert.match(out[0].title, /^Milton Thermosteel Flip Lid Flask 1000 ml Silver$/);
});

test("Flipkart results keep the variant and seller, not the tracking", () => {
  const [l] = listings(`[Milton Thermosteel Flip Lid Flask 1000 ml Silver 4.1 ★ 12,840 Ratings & 1,203 Reviews ₹449 ₹899](/milton-flask/p/itmabc123?pid=BOTX&lid=LSTY&srno=s_1_1&q=steel)`, FK, "flipkart.com");
  assert.equal(l.url, "https://www.flipkart.com/milton-flask/p/itmabc123?pid=BOTX&lid=LSTY");
});

test("a result without its own address never borrows a neighbour's", () => {
  const out = listings(`[Milton Thermosteel Flip Lid Flask 1000 ml Silver](/Milton/dp/B0AAAAAAA1) 4.2 out of 5 stars. (841) ₹949.00 [More buying options](/Milton/dp/B0AAAAAAA1)
₹20 off Next page Solimo Insulated Steel Bottle Flask 1 Litre 4.1 out of 5 stars. (30,800) ₹579.00`, AMZ, "amazon.in");
  assert.equal(out[0].direct, true);
  assert.equal(out[1].direct, false);
  assert.match(out[1].url, /^https:\/\/www\.amazon\.in\/s\?k=Solimo/);
});

test("plain text without links still reads as before", () => {
  const [l] = listings("Milton Thermosteel Flip Lid Flask 1000 ml Silver 4.2 4.2 out of 5 stars. (841) ₹949.00 M.R.P: ₹1,249.00", AMZ, "amazon.in");
  assert.deepEqual([l.price, l.mrp, l.rating, l.review_count, l.direct], [949, 1249, 4.2, 841, false]);
});

test("product pages read from Markdown keep price, rating and seller", () => {
  const url = "https://www.flipkart.com/lg-tv/p/itm123?pid=TV1&q=lg+tv";
  const { text } = readPage("# LG evo C5\n\n**4.6** | [2,01,644](/reviews)\n\n₹1,19,990\n\nSold By [ACME](/seller) 3.8 • 5 years with Flipkart", url);
  const l = parseProductPage(text, { url, title: "LG evo C5", platform: "flipkart.com" }, R);
  assert.deepEqual([l.price, l.rating, l.review_count, l.seller, l.url, l.direct], [119990, 4.6, 201644, "ACME", "https://www.flipkart.com/lg-tv/p/itm123?pid=TV1", true]);
});

test("home, category and search pages are not products", () => {
  for (const [url, kind] of [
    ["https://www.amazon.in/", "other"], ["https://www.amazon.in/b?node=123", "other"], ["https://www.amazon.in/gp/bestsellers/kitchen", "other"],
    ["https://www.flipkart.com/water-bottles/pr?sid=abc", "other"], ["https://www.croma.com/", "other"], ["https://www.croma.com/televisions/c/997", "other"],
    [AMZ, "search"], [FK, "search"],
    ["https://www.amazon.in/Milton/dp/B07XYZ1234", "product"], ["https://www.flipkart.com/x/p/itm123?pid=A&q=milton", "product"],
    ["https://www.croma.com/lg-tv/p/305123", "product"], ["https://www.myntra.com/bottles/milton/x/1234567/buy", "product"],
  ]) assert.equal(pageKind(url), kind, url);
});

test("links to other sites or scripts are ignored", () => {
  assert.equal(productUrl("javascript:void(0)", AMZ), null);
  assert.equal(productUrl("https://evil.example/dp/B0AAAAAAA1", AMZ), null);
  assert.equal(storeSearch(FK, "a b"), "https://www.flipkart.com/search?q=a%20b");
});
