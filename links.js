// Works out where store links lead, so "View" is only used for a product's own page.

const ASIN = /\/(?:dp|gp\/product|gp\/aw\/d|product-reviews)\/([A-Z0-9]{10})(?=[/?]|$)/i;
const PRODUCT_PATH = /\/(?:p|ip|itm|pd|product|products|listing|product-detail)\/|\/p-mp\d|\.product\.\d|\/\d{5,}\/buy\b|\/\d{5,}\.p$/i;

// The clean address of one product, or null if the link goes anywhere else.
export function productUrl(href, pageUrl) {
  let u, page;
  try { page = new URL(pageUrl); u = new URL(href, page); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const site = (h) => h.replace(/^(?:www|m)\./, "");
  if (site(u.hostname) !== site(page.hostname)) return null;
  if (isAmazon(u)) {
    // Sponsored results wrap the real address: /sspa/click?...&url=%2FName%2Fdp%2FB0...
    const asin = ASIN.exec(u.pathname) || (u.pathname.startsWith("/sspa/") && ASIN.exec(u.searchParams.get("url") || ""));
    return asin ? `${u.origin}/dp/${asin[1].toUpperCase()}` : null;
  }
  if (isFlipkart(u)) {
    if (!/\/p\/itm[a-z0-9]+/i.test(u.pathname)) return null;
    const keep = new URLSearchParams();
    for (const k of ["pid", "lid"]) if (u.searchParams.get(k)) keep.set(k, u.searchParams.get(k)); // colour/size, and seller
    return `${u.origin}${u.pathname}${keep.size ? `?${keep}` : ""}`;
  }
  u.hash = "";
  return PRODUCT_PATH.test(u.pathname) ? u.href : null;
}
const isAmazon = (u) => /(?:^|\.)amazon\./.test(u.hostname);
const isFlipkart = (u) => /(?:^|\.)flipkart\./.test(u.hostname);

// What kind of store page is this? "other" pages (home, category, help) are never offered as a product.
const SEARCH = /[/?&](s|search|searchB|sch)[/?=]|\/search\b|[?&](k|q|keyword)=/i;
const CATEGORY = /\/(?:b|c|cp|pl|category|categories|browse|collections?|bestsellers|stores?|brands?|offers?|deals?)(?:\/|$)/i;
export function pageKind(url) {
  let u;
  try { u = new URL(url); } catch { return "other"; }
  const known = isAmazon(u) || isFlipkart(u);
  if (known && productUrl(url, url)) return "product";
  if (SEARCH.test(url)) return "search";
  if (known || u.pathname === "/") return "other";
  if (PRODUCT_PATH.test(u.pathname)) return "product";
  return CATEGORY.test(u.pathname) ? "other" : "product";
}

// No address for the product itself: search the store for its name instead.
export function storeSearch(pageUrl, title) {
  const u = new URL(pageUrl);
  const q = encodeURIComponent(title.slice(0, 90));
  if (isAmazon(u)) return `${u.origin}/s?k=${q}`;
  if (isFlipkart(u)) return `${u.origin}/search?q=${q}`;
  return pageUrl;
}

// From search results for a product's name, pick that exact product's own page, or null.
// A store page starts with the full product name as its main heading; other headings and "similar items"
// can mention different sizes or products, so only the main heading (or page title) counts.
const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function exactPage(title, results, pageUrl) {
  const name = plain(title);
  if (name.length < 12) return null;
  for (const r of results) {
    const url = productUrl(r.url, pageUrl);
    if (!url) continue;
    const headings = (r.content || "").split(/(?:^|\s)#\s+/).slice(1);
    if ([r.title || "", ...headings].some((h) => plain(h).startsWith(name))) return url;
  }
  return null;
}
