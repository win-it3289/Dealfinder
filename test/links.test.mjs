import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exactPage, pageKind, productUrl, storeSearch } from "../links.js";

const AMZ = "https://www.amazon.in/s?k=steel+bottle";
const FK = "https://www.flipkart.com/search?q=steel+bottle";

test("home, category and search pages are not products", () => {
  for (const [url, kind] of [
    ["https://www.amazon.in/", "other"], ["https://www.amazon.in/b?node=123", "other"], ["https://www.amazon.in/gp/bestsellers/kitchen", "other"],
    ["https://www.flipkart.com/water-bottles/pr?sid=abc", "other"], ["https://www.croma.com/", "other"], ["https://www.croma.com/televisions/c/997", "other"],
    [AMZ, "search"], [FK, "search"], ["https://www.amazon.in/best-steel-bottle-1-litre/s?k=best+steel+bottle", "search"],
    ["https://www.amazon.in/Milton/dp/B07XYZ1234", "product"], ["https://www.flipkart.com/x/p/itm123?pid=A&q=milton", "product"],
    ["https://www.croma.com/lg-tv/p/305123", "product"], ["https://www.myntra.com/bottles/milton/x/1234567/buy", "product"],
    ["https://www.jiomart.com/product/the-better-home-bottle-mj7jrs-53928707", "product"],
  ]) assert.equal(pageKind(url), kind, url);
});

test("product addresses are cleaned but keep the variant and seller", () => {
  assert.equal(productUrl("https://www.amazon.in/Milton/dp/B0AAAAAAA1/ref=sr_1_1?keywords=x", AMZ), "https://www.amazon.in/dp/B0AAAAAAA1");
  assert.equal(productUrl("/milton/p/itmabc123?pid=BOTX&lid=LSTY&srno=s_1_1&q=steel", FK), "https://www.flipkart.com/milton/p/itmabc123?pid=BOTX&lid=LSTY");
});

test("links to other sites, scripts or non-product pages are not product addresses", () => {
  for (const href of ["javascript:void(0)", "https://evil.example/dp/B0AAAAAAA1", AMZ]) assert.equal(productUrl(href, AMZ), null);
});

test("without an address, search the store for the name", () => {
  assert.equal(storeSearch(FK, "a b"), "https://www.flipkart.com/search?q=a%20b");
  assert.equal(storeSearch("https://www.amazon.in/x/s?k=y", "a b"), "https://www.amazon.in/s?k=a%20b");
});

// Shortened real search replies for three bottles.
const saved = JSON.parse(readFileSync(new URL("./pages/lookup.json", import.meta.url), "utf8"));
test("a lookup finds the exact product's page", () => {
  const found = saved.map((s) => exactPage(s.title, s.results, AMZ));
  assert.deepEqual(found, ["B08FXNP7CH", "B0B4RZ3XNP", "B00N3L3XB6"].map((id) => `https://www.amazon.in/dp/${id}`));
});
test("a lookup never settles for another size or a page that only mentions the product", () => {
  const [solimo, , cello] = saved;
  assert.equal(exactPage(cello.title.replace("1000 ml", "750 ml"), cello.results, AMZ), null);
  assert.equal(exactPage(solimo.title, solimo.results.filter((r) => !r.url.includes("B08FXNP7CH")), AMZ), null);
});
