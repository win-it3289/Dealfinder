// Finds each product's own address on a store page, so "View" opens the product and not the store's home or search page.

// Store pages arrive as Markdown. This turns one into plain text (which the price and rating readers expect)
// and remembers where each link sat in that text.
export function readPage(markdown, pageUrl) {
  const links = [];
  let text = "";
  const add = (s) => {
    s = s.replace(/\\([\\`*_{}[\]()#+\-.!|~>&])/g, "$1").replace(/\*\*|__(?=\S)|(?<=\S)__|`/g, "").replace(/\s+/g, " ");
    text += /(^|\s)$/.test(text) ? s.replace(/^ /, "") : s;
  };
  const source = String(markdown || "").replace(/^[ \t]*(?:#{1,6}|[*+-])[ \t]+/gm, "").replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, "");
  const ADDRESS = String.raw`\(\s*<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+"[^"]*")?\s*\)`;
  const IMAGE = String.raw`!\[((?:\\.|[^\]\\])*)\]${ADDRESS}`; // groups: alt, address
  const token = new RegExp(String.raw`${IMAGE}|\[((?:${IMAGE}|\\.|[^\[\]\\])*)\]${ADDRESS}`, "g");
  let last = 0;
  for (const m of source.matchAll(token)) {
    add(source.slice(last, m.index));
    last = m.index + m[0].length;
    if (!m[0].startsWith("[")) continue; // a picture on its own
    const inside = m[3];
    const alts = [];
    const words = inside.replace(new RegExp(IMAGE, "g"), (_, alt) => { alts.push(alt); return " "; });
    const at = text.length;
    add(words);
    const url = productUrl(m[m.length - 1], pageUrl);
    if (url) links.push({ at, end: text.length, url, label: `${words} ${alts.join(" ")}` });
  }
  add(source.slice(last));
  return { text: text.trimEnd(), links };
}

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

// The address belonging to one listing on a search page. from/to: the text since the previous listing;
// titleAt: where this title starts; ratingAt: where its rating starts. Returns null rather than guess.
const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function linkFor(title, links, { from, titleAt, ratingAt, to }) {
  const near = links.filter((l) => l.at >= from && l.at < to);
  const name = plain(title);
  const named = near.filter((l) => {
    const label = plain(l.label);
    const [short, long] = label.length < name.length ? [label, name] : [name, label];
    return short.length >= 12 && long.includes(short);
  });
  if (named.length) return (named.filter((l) => l.at <= ratingAt).pop() || named[0]).url;
  const own = new Set(near.filter((l) => l.at >= titleAt).map((l) => l.url));
  return own.size === 1 ? [...own][0] : null;
}

// No address for the product itself: search the store for its name instead.
export function storeSearch(pageUrl, title) {
  const u = new URL(pageUrl);
  const q = encodeURIComponent(title.slice(0, 90));
  if (isAmazon(u)) return `${u.origin}/s?k=${q}`;
  if (isFlipkart(u)) return `${u.origin}/search?q=${q}`;
  return pageUrl;
}
