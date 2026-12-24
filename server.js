// Pakka: finds the cheapest *trustworthy* option for a product across e-commerce platforms.
// Runs entirely on free tools:
//   • a local open-source model through Ollama (default: gemma3:4b, which can also read photos)
//     or, when GROQ_API_KEY is set (free online hosting), open models through Groq's free API
//   • Tavily web search (free plan: 1,000 credits/month, no card). One search here uses 4 credits.
//
// Flow for each search:
//   1. If a photo is given, the local model identifies the product.
//   2. Tavily searches the region's stores (Amazon separately, so other stores get a fair share), off-brand
//      alternatives, and the wider web for independent reviews.
//   3. CODE reads titles, prices, ratings and rating counts from the pages (store search pages are split into
//      individual products), and applies your minimum rating / rating count / budget.
//   4. The local MODEL only judges what needs judgement: is it the right product, is the seller trustworthy,
//      do the reviews look genuine. It never supplies numbers, so it can't invent a deal.

import express from "express";
import { readFileSync, existsSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { exactPage, pageKind, productUrl, storeSearch } from "./links.js";
import { createTracker, readPrice, resendSender } from "./tracker.js";

// ---------- Config (.env file or environment) ----------
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const PORT = process.env.PORT || 3000;
const OLLAMA = (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/$/, "");
// With a Groq key the AI runs online, so the app can live on a small free server. Without one it uses Ollama.
const GROQ_KEY = process.env.GROQ_API_KEY || "";
const HOSTED = Boolean(process.env.RENDER); // Render sets this itself
const MODEL = GROQ_KEY ? process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b" : process.env.OLLAMA_MODEL || "gemma3:4b"; // reads photos
// Optional smaller, faster text-only model for the trust checks (the slowest step). Defaults to MODEL.
const JUDGE_MODEL = GROQ_KEY ? process.env.GROQ_MODEL || "openai/gpt-oss-20b" : process.env.JUDGE_MODEL || MODEL;
const TAVILY_KEY = () => process.env.TAVILY_API_KEY || "";
const MAX_JUDGED = 12; // listings sent to the model per search (keeps small models fast)

// Passcode: a public address without one would let strangers use up your free Tavily and Groq allowance.
const PASSCODE = process.env.APP_PASSCODE || "";
if (HOSTED && PASSCODE.length < 8) {
  console.error("Set APP_PASSCODE (at least 8 characters) in the hosting settings before putting this app online.");
  process.exit(1);
}
const sha = (s) => createHash("sha256").update(s).digest();
async function requirePasscode(req, res, next) {
  if (!PASSCODE || timingSafeEqual(sha(req.get("x-passcode") || ""), sha(encodeURIComponent(PASSCODE)))) return next();
  await new Promise((r) => setTimeout(r, 1000)); // slows down guessing
  res.status(401).json({ error: "Wrong passcode." });
}

const app = express();
app.use(express.static("public"));
app.use(["/api/search", "/api/find", "/api/unlock", "/api/track", "/api/tracked"], requirePasscode); // checked before any upload is read
app.use(express.json({ limit: "12mb" }));
app.post("/api/unlock", (_req, res) => res.json({ ok: true }));

// ---------- Regions: stores (first = Amazon), Tavily country, currency ----------
const REGIONS = {
  India: { country: "india", symbol: "₹", currency: "INR", locale: "en-IN", stores: ["amazon.in", "flipkart.com", "meesho.com", "myntra.com", "ajio.com", "croma.com", "reliancedigital.in", "tatacliq.com", "jiomart.com", "nykaa.com", "firstcry.com", "snapdeal.com"] },
  "United States": { country: "united states", symbol: "$", currency: "USD", locale: "en-US", stores: ["amazon.com", "walmart.com", "target.com", "bestbuy.com", "ebay.com", "costco.com", "homedepot.com", "newegg.com", "etsy.com"] },
  "United Kingdom": { country: "united kingdom", symbol: "£", currency: "GBP", locale: "en-GB", stores: ["amazon.co.uk", "argos.co.uk", "currys.co.uk", "johnlewis.com", "ebay.co.uk", "very.co.uk", "ao.com"] },
  Canada: { country: "canada", symbol: "$", currency: "CAD", locale: "en-CA", stores: ["amazon.ca", "walmart.ca", "bestbuy.ca", "canadiantire.ca", "costco.ca", "ebay.ca"] },
  Australia: { country: "australia", symbol: "$", currency: "AUD", locale: "en-AU", stores: ["amazon.com.au", "jbhifi.com.au", "kmart.com.au", "bigw.com.au", "officeworks.com.au", "thegoodguys.com.au", "ebay.com.au"] },
  Germany: { country: "germany", symbol: "€", currency: "EUR", locale: "de-DE", stores: ["amazon.de", "otto.de", "mediamarkt.de", "saturn.de", "ebay.de", "kaufland.de"] },
  UAE: { country: "united arab emirates", symbol: "AED", currency: "AED", locale: "en-AE", stores: ["amazon.ae", "noon.com", "carrefouruae.com", "sharafdg.com", "luluhypermarket.com"] },
};

// ---------- AI: Groq online, Ollama locally ----------
const askModel = (opts) => (GROQ_KEY ? groqChat(opts) : ollamaChat(opts));

// Groq can't stream schema-checked answers, so onText is not used: all judgements arrive together.
async function groqChat({ messages, schema, model = MODEL, onWait }) {
  const { $schema, ...jsonSchema } = z.toJSONSchema(schema);
  const body = JSON.stringify({
    model,
    temperature: 0.1,
    ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
    messages: messages.map(({ images, ...m }) =>
      images
        ? { ...m, content: [{ type: "text", text: m.content }, ...images.map((b64) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } }))] }
        : m,
    ),
    response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: jsonSchema } },
  });
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${GROQ_KEY}` },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) return schema.parse(JSON.parse((await res.json()).choices[0].message.content));
    const detail = (await res.json().catch(() => ({}))).error?.message || "";
    if (res.status === 401) throw new Error("Groq rejected the API key. Check GROQ_API_KEY.");
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after")) || 60;
      if (attempt === 1 && wait <= 65) { // the per-minute limit: worth waiting for
        onWait?.(Math.ceil(wait));
        await new Promise((r) => setTimeout(r, wait * 1000)); continue; }
      throw new Error("Groq's free limit is reached for now, so trust checks couldn't run. Try again later.");
    }
    throw new Error(`Groq error ${res.status}: ${detail.slice(0, 200)}`);
  }
}

// ---------- Ollama ----------
async function ollamaChat({ messages, schema, onText, model = MODEL }) {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      stream: true, // streamed so slow CPUs don't hit HTTP timeouts
      keep_alive: "30m", // keep the model loaded between searches
      format: z.toJSONSchema(schema),
      // 4,096 is plenty for these requests (~2,000 tokens) and lets a 3B model fit entirely on a 4 GB GPU.
      options: { temperature: 0.1, num_ctx: 4096 },
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    if (res.status === 404) throw new Error(`Model "${model}" isn't downloaded. Run: ollama pull ${model}`);
    throw new Error(`Ollama error ${res.status}: ${t.slice(0, 200)}`);
  }
  let out = "";
  let buf = "";
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.error) throw new Error(`Ollama: ${ev.error}`);
      const piece = ev.message?.content || "";
      out += piece;
      if (onText && piece) onText(out);
    }
  }
  return schema.parse(JSON.parse(out));
}

// While the model is still writing {"judgements":[{...},{...},…, pull out each object as soon as it's complete,
// so results can be shown one by one instead of after the whole answer.
function completedItems(text, key) {
  const start = text.indexOf(`"${key}"`);
  if (start < 0) return [];
  const open = text.indexOf("[", start);
  if (open < 0) return [];
  const items = [];
  let depth = 0, inStr = false, esc = false, objStart = -1;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth++ === 0) objStart = i; }
    else if (c === "}") { if (--depth === 0 && objStart >= 0) { try { items.push(JSON.parse(text.slice(objStart, i + 1))); } catch {} objStart = -1; } }
    else if (c === "]" && depth === 0) break;
  }
  return items;
}

// ---------- Caches: repeat searches are instant and don't use Tavily credits ----------
const tavilyCache = new Map(); // search body -> { at, results }
const resultCache = new Map(); // search settings -> { at, data }
const TAVILY_TTL = 6 * 60 * 60 * 1000; // 6 hours
const RESULT_TTL = 60 * 60 * 1000; // 1 hour
function cacheGet(map, key, ttl) {
  const hit = map.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  map.delete(key);
  return null;
}
function cacheSet(map, key, value) {
  map.set(key, { at: Date.now(), value });
  if (map.size > 200) map.delete(map.keys().next().value); // keep memory bounded
}

// ---------- Tavily ----------
async function tavily(body) {
  const key = JSON.stringify(body);
  const cached = cacheGet(tavilyCache, key, TAVILY_TTL);
  if (cached) return cached;
  const results = await tavilyFetch(body);
  cacheSet(tavilyCache, key, results);
  return results;
}
async function tavilyFetch(body, endpoint = "search") {
  const res = await fetch(`https://api.tavily.com/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TAVILY_KEY()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 401) throw new Error("Tavily rejected the API key. Check TAVILY_API_KEY in your .env file.");
  if (res.status === 432 || res.status === 429) throw new Error("Tavily free-plan limit reached for now. Try again later.");
  if (!res.ok) throw new Error(`Search failed (${res.status}).`);
  return (await res.json()).results || [];
}

// ---------- Reading store pages (all numbers come from here, never from the model) ----------
const num = (s) => {
  const t = String(s).toLowerCase().replace(/,/g, "");
  return t.endsWith("k") ? Math.round(parseFloat(t) * 1000) : Number(t);
};
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const squash = (t) => (t || "").replace(/\s+/g, " ").trim();
const formatPrice = (v, R) => {
  const frac = Number.isInteger(v) ? 0 : 2;
  return `${R.symbol}${v.toLocaleString(R.locale, { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
};
const platformOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

// Product pages end with "similar products" carousels full of other items' prices: cut them off.
const TAIL_MARKERS = /Similar Products|Customers who (?:viewed|bought)|Products related to this item|Frequently bought together|Sponsored products related|Hang on, loading content|You might be interested|Compare with similar items|Recently viewed/i;
const mainPart = (text) => { const i = text.search(TAIL_MARKERS); return i > 0 ? text.slice(0, i) : text; };

const TITLE_NOISE = /^(?:\(\d+ new offers?\)|Sort By\b.*?Newest First|More Buying Choices\s+\S+\s*[\d,.]*\s*\(\d+[^)]*\)|More results|Based on star rating and number of customer ratings|Service: Device Setup|Up ?to \S+ Off on Exchange|Bank Offer|Only (?:few|\d+) left(?: in stock)?\.?|Currently unavailable|Or fastest delivery\s+(?:(?:Today|Tomorrow)\s+\d{1,2}\s*[ap]m\s*-\s*\d{1,2}\s*[ap]m|(?:Today|Tomorrow|\w{3}),?\s+\d{1,2}\s+\w{3,9}))\s*/i;
function cleanTitle(t) {
  t = squash(t);
  // Repeat until nothing more comes off: removing one piece of page text can uncover another.
  for (let prev = ""; prev !== t; ) { prev = t; t = tidyTitle(t.replace(TITLE_NOISE, "")); }
  return t.slice(0, 160);
}
function tidyTitle(t) {
  return t
    // store-page noise that ends up in front of product names
    .replace(/^.*?(?:\+\d+ other colou?rs?\/patterns?|Customi[sz]e now|Results for "[^"]*"|for "[^"]*")\s*/i, "")
    .replace(/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\d{1,2}\s+\w{3,9}\s*)+/i, "")
    .replace(/^in\s+.{3,40}?\s+(?=\+\d+\s)/i, "") // "in Insulated Bottles +4 …" (best-seller badge)
    .replace(/^\+\d+\s+/, "") // "+4 …" (colour swatches)
    .replace(/^(?:Buy|Shop)\s+/i, "")
    .replace(/\s*(?:Rs\.?\s?\d+ Price in India.*|Online at (?:Best|Low) Prices?.*|[-|:]\s*(?:Amazon|Flipkart|Meesho|Croma|JioMart|Myntra|Snapdeal|Walmart|Target|Best Buy|eBay)\b.*)$/i, "")
    .replace(/^(?:[\s|:.,-]+|₹\s?[\d,.]+|\d{1,3}(?:,\d{2,3})+(?:\.\d+)?)+/, "") // stray prices, but keep "55 inch …"
    .replace(/^(.{12,}?)\s+\1(?=\s|$)/, "$1"); // the same name printed twice
}

// Split a store search/category page into individual products.
function parseListingPage(text, page, R) {
  const sym = escRe(R.symbol);
  const price = `${sym}\\s?([\\d,]+(?:\\.\\d{2})?)`;
  const patterns = [
    // Amazon: "<title> 4.2 4.2 out of 5 stars. (841) ₹949.00 ... M.R.P: ₹1,249.00"
    new RegExp(`(\\d\\.\\d)\\s+(?:\\1\\s+)?out of 5 stars\\.?\\s*\\(([\\d.,]+[kK]?)\\)(.{0,160}?)${price}(?:.{0,60}?M\\.?R\\.?P\\.?:?\\s*${price})?`, "g"),
    // Flipkart-style: "<title> 4.1 ★ 12,840 Ratings & 1,203 Reviews ... ₹449 ₹899"
    new RegExp(`(\\d\\.\\d)\\s*★?\\s*([\\d,]+)\\s*Ratings(?:\\s*&\\s*[\\d,]+\\s*Reviews)?(.{0,300}?)${price}(?:\\s*${price})?`, "g"),
  ];
  const BOUNDARY = /M\.?R\.?P\.?:?\s*[^\s\d]*\s?[\d,.]+|\(\d+% off\)|\d+% off|Next page|Previous page|Shop now|Let us know|Sponsored|Limited time deal|FREE delivery.*?(?=[A-Z][a-z])|Get it by \w+ \d+|bought in past month|Add to cart|See options|Best seller|Amazon's Choice|Overall Pick/gi;
  const out = [];
  for (const re of patterns) {
    let last = 0;
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(last, m.index - 320), m.index);
      last = m.index + m[0].length;
      const parts = before.split(BOUNDARY);
      const title = cleanTitle(parts[parts.length - 1]);
      if (title.length < 15 || /class=|&lt;|&gt;/.test(title)) continue;
      if (/currently unavailable/i.test(parts[parts.length - 1])) continue;
      const p = num(m[4]);
      const mrp = m[5] ? num(m[5]) : null;
      out.push({
        title,
        platform: page.platform,
        url: storeSearch(page.url, title), // Tavily's copy of a search page has no links to the products on it
        direct: false,
        price: p > 0 ? p : null,
        mrp: mrp && mrp > p ? mrp : null,
        rating: Number(m[1]),
        review_count: num(m[2]),
        seller: "",
        signals: "",
      });
    }
    if (out.length) break;
  }
  return out;
}

// Read a single product page.
function parseProductPage(text, page, R) {
  const main = mainPart(text);
  const sym = escRe(R.symbol);
  // Flipkart: "4.6 | 2,01,644 ₹79,900"
  const flip = /(\d\.\d)\s*\|\s*(\d[\d,]*)(?=\s)/.exec(main);
  // First selling price, skipping M.R.P / list prices, and amounts that aren't the item's price
  // (monthly payments, discounts, exchange offers, protection plans).
  let price = null;
  let mrp = null;
  for (const m of main.matchAll(new RegExp(`(M\\.?R\\.?P\\.?:?|List Price:?|Was:?)?\\s*${sym}\\s?([\\d,]+(?:\\.\\d{2})?)(\\s+AD\\b)?`, "gi"))) {
    const v = num(m[2]);
    if (!(v > 0) || m[3]) continue; // skip sponsored-ad prices
    const before = main.slice(Math.max(0, m.index - 110), m.index);
    const after = main.slice(m.index + m[0].length, m.index + m[0].length + 14);
    if (/^\s*(?:\/|x \d|per month|off\b|cashback|discount)/i.test(after)) continue;
    if (/(?:\+|Up ?to|Starting (?:at|from)(?: just)?|Pay|Save|EMI(?: from)?|Buy at|or)\s*$/i.test(before) || /AppleCare|Protect\+|Protection Plan|Extended Warranty|service coverage/i.test(before)) continue;
    if (m[1]) { mrp ??= v; continue; }
    if (price == null) price = v;
  }
  const ratingM =
    /(\d(?:\.\d)?)\s*out of\s*5 stars?\.?\s*\)?\s*\(?([\d.,]+[kK]?)?\)?/i.exec(main) ||
    flip ||
    /(\d\.\d)\s*★?\s*([\d,]+)\s*Ratings/i.exec(main);
  const countM = /([\d,]{2,})\s*(?:global\s*)?ratings/i.exec(main);
  const review_count = ratingM?.[2] ? num(ratingM[2]) : countM ? num(countM[1]) : null;

  const signals = [];
  // "Sold By ACME 3.8 • 5 years with Flipkart" / "Seller: ACME See other sellers 4.1 • 11 years with Flipkart"
  const sellerM = /(?:Sold By|Seller:)\s+([A-Za-z0-9][\w&.\-]{1,40})(?:\s+(?:See other sellers|Show all sellers|\|))*\s*(?:(\d\.\d)\s*•\s*)?(\d+\s+(?:years?|months?)\s+with\s+\w+)?/i.exec(main);
  if (sellerM?.[2]) signals.push(`seller rated ${sellerM[2]}`);
  if (sellerM?.[3]) signals.push(`seller ${sellerM[3]}`);
  for (const [re, label] of [
    [/Flipkart Assured/i, "Flipkart Assured"],
    [/Fulfilled by Amazon|Ships from\s+Amazon|Sold by\s+Amazon/i, "fulfilled by Amazon"],
    [/(\d+)\s*Days?\s*(?:Replacement|Return)/i, null],
    [/(\d+)\s*(?:Year|Month)s?\s*Warranty/i, null],
    [/Cash on Delivery/i, "cash on delivery"],
    [/(\d+K?\+?) bought in past month/i, null],
    [/(\d+)% positive ratings/i, null],
  ]) {
    const m = re.exec(main);
    if (m) signals.push(label || m[0]);
  }
  return {
    title: cleanTitle(page.title),
    platform: page.platform,
    url: productUrl(page.url, page.url) || page.url,
    direct: true,
    price,
    mrp: mrp && price && mrp > price ? mrp : null,
    rating: ratingM ? Number(ratingM[1]) : null,
    review_count,
    seller: sellerM?.[1]?.trim() || "",
    signals: signals.join("; "),
  };
}

// Sizes: "1 litre", "1L", "1000 ml", "500g", "128GB", "55 inch". If the shopper asked for a size and a title
// states a different size of the same kind, it's the wrong product.
const UNITS = { ml: ["vol", 1], l: ["vol", 1000], ltr: ["vol", 1000], litre: ["vol", 1000], liter: ["vol", 1000], litres: ["vol", 1000], liters: ["vol", 1000], g: ["mass", 1], gm: ["mass", 1], kg: ["mass", 1000], gb: ["data", 1], tb: ["data", 1024], inch: ["len", 1], inches: ["len", 1], mah: ["charge", 1] };
function sizesIn(text) {
  const out = [];
  for (const m of text.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(ml|ltr|litres?|liters?|l|kg|gm|g|gb|tb|inch(?:es)?|mah)\b/g)) {
    const [dim, mult] = UNITS[m[2]];
    out.push({ dim, value: parseFloat(m[1]) * mult });
  }
  return out;
}
function sizeMismatch(wanted, title) {
  const have = sizesIn(title);
  for (const w of wanted) {
    const same = have.filter((h) => h.dim === w.dim);
    if (same.length && !same.some((h) => Math.abs(h.value - w.value) <= w.value * 0.05)) return true;
  }
  return false;
}

// Clear contradictions between what was asked for and a title. Small models often miss these.
const CONFLICTS = [
  { wants: /insulated|vacuum|double[- ]?wall|thermo|hot (?:and|&) cold/i, bad: /single[- ]?wall/i, why: "single-wall, not insulated",
    need: /insulat|vacuum|double[- ]?wall|thermo|thermos|hot (?:and|&) cold|\bflask\b|\d+\s*hrs?\b/i, missing: "doesn't say it's insulated" },
  { wants: /\bsteel\b|\bmetal\b|aluminium|aluminum/i, bad: /\bplastic\b|\bPET\b|tritan/i, unless: /\bsteel\b|\bmetal\b/i, why: "not steel/metal" },
  { wants: /\bglass\b/i, bad: /\bplastic\b/i, unless: /\bglass\b/i, why: "not glass" },
  { wants: /wireless|bluetooth|\btws\b/i, bad: /\bwired\b/i, unless: /wireless|bluetooth/i, why: "wired, not wireless",
    need: /wireless|bluetooth|\btws\b|true wireless/i, missing: "doesn't say it's wireless" },
  { wants: /\bwired\b/i, bad: /wireless|bluetooth/i, unless: /\bwired\b/i, why: "wireless, not wired" },
  // ENC (call noise reduction) is not ANC, so it doesn't count.
  { wants: /\banc\b|active noise|noise[- ]cancel/i, bad: /$^/, need: /\banc\b|active noise|noise[- ]cancel/i, missing: "doesn't say it has ANC" },
];
CONFLICTS.push(
  { wants: /\boled\b/i, bad: /$^/, need: /oled/i, missing: "not OLED" },
  { wants: /\bqled\b/i, bad: /$^/, need: /qled/i, missing: "not QLED" },
);

// Things sold FOR a product (cases, chargers…) are the wrong item unless they were asked for.
const ACCESSORY = /\b(?:case|cover|protector|tempered glass|screen guard|skin|sleeve|pouch|backpack|stand|holder|mount|strap|charger|adapter|cable|replacement|refill|spare|remote|sticker|decal|cleaning kit|cleaning brush|cooling pad|keyboard cover)s?\b/i;
const MADE_FOR = /\b(?:case|cover|protector|guard|charger|cable|strap|mount)\b.{0,40}\bfor\b|\bcompatible with\b|^for\b/i;
// Only the start of a title says what the item is: "Earbuds, 40H battery, with charging case" isn't a case.
const isAccessory = (title) => {
  const start = title.split(/[|,(]/)[0];
  return MADE_FOR.test(start) || ACCESSORY.test(start.split(/\swith\s/i)[0]);
};
const FILLER = new Set("a an and the of for with in on to under below above within upto up less than best good top cheap cheapest budget value new latest buy price prices online india rs inr rated quality original genuine around about me my i want need please or from by k lakh".split(" "));
const BUDGET_WORDS = /\b(?:under|below|within|less than|up ?to|around|about)\s*(?:rs\.?|inr|₹|\$|£|€)?\s*[\d,.]+\s*(?:k|lakhs?)?\b/gi;

// What a title must contain to be the product asked for: model numbers such as "RTX 4060" or "iPhone 16",
// plus the words used to rank how closely each title matches.
function wantedSpecs(wanted) {
  const text = wanted.toLowerCase().replace(BUDGET_WORDS, " ");
  const noSizes = text.replace(/\d+(?:\.\d+)?\s*-?(?:ml|ltr|litres?|liters?|l|kg|gm|g|gb|tb|inch(?:es)?|mah|cm|mm|w|watts?|hz|mp|years?|yrs?|pcs|pieces|pack|star|ton)\b/g, " | ");
  const words = noSizes.match(/[a-z0-9+]+|\|/g) || [];
  const models = [];
  words.forEach((w, i) => {
    if (!/\d/.test(w)) return;
    if (/[a-z]/.test(w) || w.length >= 3) models.push(new RegExp(`(?<!${/[a-z]/.test(w) ? "[a-z0-9]" : "\\d"})${escRe(w).replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/g, "[\\s-]?")}(?![a-z0-9])`, "i"));
    else if (/^[a-z]+$/.test(words[i - 1] || "") && !FILLER.has(words[i - 1])) models.push(new RegExp(`${words[i - 1]}[\\s-]*${w}(?![a-z0-9])`, "i"));
  });
  const terms = [...new Set((text.match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1 && !FILLER.has(w)))];
  return { models, terms };
}
function matchScore(terms, title) {
  if (!terms.length) return 1;
  const words = new Set((title.toLowerCase().match(/[a-z0-9]+/g) || []).flatMap((w) => [w, w.replace(/s$/, "")]));
  const joined = title.toLowerCase().replace(/[^a-z0-9]/g, "");
  return terms.filter((t) => words.has(t) || words.has(t.replace(/s$/, "")) || (t.length > 4 && joined.includes(t.replace(/s$/, "")))).length / terms.length;
}

// Costly items sell less, so they collect fewer ratings. Used when the shopper hasn't chosen a number.
const INR_VALUE = { INR: 1, USD: 85, GBP: 110, CAD: 62, AUD: 56, EUR: 95, AED: 23 }; // rough, only for these steps
function autoMinReviews(price, currency) {
  const inr = (price || 0) * (INR_VALUE[currency] || 1);
  return inr > 75000 ? 10 : inr > 20000 ? 30 : 100;
}
const PACK = /\b(?:set|pack|combo) of \d+|\b\d+\s*(?:pcs|pieces|pack)\b/i;
function conflicts(wanted, title) {
  const out = [];
  for (const c of CONFLICTS) {
    if (!c.wants.test(wanted)) continue;
    if (c.bad.test(title) && !(c.unless && c.unless.test(title))) out.push(c.why);
    else if (c.need && !c.need.test(title)) out.push(c.missing);
  }
  if (PACK.test(title) && !/pack|set|combo|pcs|pieces/i.test(wanted)) out.push("multi-pack (price covers several items)");
  return out;
}

// Warning signs of bought or fake reviews. Small models often miss these, so code checks them.
// One sign alone can be innocent (a good new product); two or more and the listing falls short.
function fakeReviewSigns(l) {
  const signs = [];
  if (l.rating >= 4.7 && l.review_count != null && l.review_count < 500) signs.push(`${l.rating}★ from only ${l.review_count} ratings`);
  if (l.mrp && l.price && 1 - l.price / l.mrp >= 0.8) signs.push(`${Math.round((1 - l.price / l.mrp) * 100)}% off`);
  if (/seller \d+\s+months? with/i.test(l.signals)) signs.push("seller is under a year old");
  const sr = /seller rated (\d\.\d)/.exec(l.signals);
  if (sr && Number(sr[1]) < 3.5) signs.push(`seller rated ${sr[1]}`);
  return signs;
}

// ---------- What the model returns ----------
const IdentifySchema = z.object({
  printed_text: z.string().describe("all text printed on the item, copied exactly; empty if none"),
  size: z.string().describe("size or capacity from the printed text, e.g. 750 ml; empty if not printed"),
  product: z.string().describe("short shopping name: item type plus any brand, size or capacity and material readable in the photo, e.g. 750 ml insulated steel water bottle"),
  category: z.string(),
  search_query: z.string().describe("best query to find this item on shopping sites"),
});

// Kept deliberately small: every word the model writes costs time (~8 words/sec on a 4 GB GPU).
// Judgements come first so they can be shown while the model is still writing.
const JudgeSchema = z.object({
  judgements: z.array(
    z.object({
      id: z.number(),
      relevant: z.boolean().describe("false if not the product the shopper wants (wrong item, wrong size, accessory)"),
      not_stated: z.string().describe("requested features the title doesn't mention, a few words; empty if none"),
      is_off_brand: z.boolean().describe("true for generic or little-known brands"),
      trust_score: z.number().describe("0-100 trust in buying this listing"),
      review_authenticity: z.enum(["high", "medium", "low"]),
      note: z.string().describe("max 12 words: evidence for the trust/review judgement"),
    }),
  ),
  review_consensus: z.string().describe("max 20 words: what independent reviewers say"),
});

// Brand from the title: "Amazon Brand - Solimo …" -> Solimo, "The Better Home …" -> The Better Home.
function brandOf(title) {
  const own = /^(?:Amazon|Flipkart) Brand\s*[-–]\s*(\S+)/i.exec(title);
  if (own) return own[1];
  const w = title.split(/[\s|,]+/);
  return /^the$/i.test(w[0]) ? w.slice(0, 3).join(" ") : w[0];
}

const JUDGE_RULES = `You are a careful shopping assistant judging store listings. Numbers were already read from the pages; do not change them.

For each listing decide:
- relevant: is this the product the shopper asked for? False if it is a different kind of item, an accessory, a different model (iPhone 16e or 16 Pro when they want iPhone 16; RTX 4050 when they want RTX 4060), or the title contradicts the request (QLED when they want OLED, "single wall" when they want insulated, a different size). Titles often leave features out: if a feature is simply not mentioned, relevant is still true.
- not_stated: requested features the title doesn't mention, e.g. "Dolby Atmos". Empty if none.
- trust_score (0-100): platform-fulfilled, brand store, "Assured", established sellers, warranty and easy returns raise trust. Unknown or very new sellers, and discounts that look too good to be true (over 75% off), lower it.
- review_authenticity: many ratings with a believable average (3.9-4.6) = high. A perfect or near-perfect rating from few ratings, or a huge discount with very high rating, = low or medium. Use the independent review notes if they mention the product or brand.
- is_off_brand: generic, private-label or little-known brand. Off-brand items are fine when they pass.

Keep each note very short. Some listings have no visible rating: judge relevance the same way and set review_authenticity to "medium". Judge the ids in order and return one judgement for every id.`;

// ---------- Health check (shown as a banner in the UI) ----------
app.get("/api/health", async (_req, res) => {
  const status = { model: MODEL, ollama: false, modelReady: false, tavily: Boolean(TAVILY_KEY()), online: Boolean(GROQ_KEY), hosted: HOSTED, locked: Boolean(PASSCODE), tracking: Boolean(tracker) };
  if (GROQ_KEY) return res.json({ ...status, model: JUDGE_MODEL });
  try {
    const tags = await (await fetch(`${OLLAMA}/api/tags`)).json();
    status.ollama = true;
    const have = (name) => (tags.models || []).some((m) => m.name === name || m.name === `${name}:latest`);
    const missing = [MODEL, JUDGE_MODEL].find((m) => !have(m));
    status.modelReady = !missing;
    if (missing) status.model = missing; // the banner tells you which one to pull
    else if (JUDGE_MODEL !== MODEL) status.model = `${MODEL} + ${JUDGE_MODEL}`;
  } catch {}
  res.json(status);
});
app.get("/api/regions", (_req, res) => res.json(Object.keys(REGIONS)));

// ---------- Find one product's own page, when its button is tapped (1 Tavily credit, then remembered for 6 hours) ----------
const regionOf = (url) => Object.keys(REGIONS).find((name) => REGIONS[name].stores.some((s) => `.${platformOf(String(url))}`.endsWith(`.${s}`)));
async function findProduct(title, url, region) {
  const results = await tavily({ query: title.slice(0, 200), search_depth: "basic", max_results: 20, country: REGIONS[region].country, include_domains: [platformOf(url)] });
  return exactPage(title, results, url);
}
app.post("/api/find", async (req, res) => {
  const { title, url } = req.body || {};
  const region = regionOf(url);
  if (typeof title !== "string" || !title.trim() || !region) return res.status(400).json({ error: "Unknown product or store." });
  try {
    res.json({ url: await findProduct(title, url, region) });
  } catch (err) {
    console.error(err);
    res.json({ url: null }); // the button opens a store search instead
  }
});

// ---------- Price tracking (on when DATABASE_URL is set) ----------
// Today's prices for a list of products. Tavily charges 1 credit for every 5 pages it can read.
async function fetchPrices(items) {
  const prices = new Map();
  for (let i = 0; i < items.length; i += 20) { // Tavily takes 20 addresses at a time
    const batch = items.slice(i, i + 20);
    for (const r of await tavilyFetch({ urls: batch.map((b) => b.url), extract_depth: "basic", format: "text" }, "extract")) {
      const item = batch.find((b) => b.url === r.url);
      if (!item) continue;
      const R = REGIONS[item.region];
      prices.set(r.url, readPrice(squash(r.raw_content), r.url, R.symbol, (text, url) => parseProductPage(text, { url, title: "", platform: platformOf(url) }, R).price));
    }
  }
  return prices;
}
const ALERT_EMAIL = process.env.ALERT_EMAIL || "";
const CHECK_TOKEN = process.env.CHECK_TOKEN || ""; // lets the daily timer start a check without knowing your passcode
const canEmail = Boolean(process.env.RESEND_API_KEY && ALERT_EMAIL);
const tracker = process.env.DATABASE_URL
  ? createTracker({
      databaseUrl: process.env.DATABASE_URL,
      fetchPrices,
      sendEmail: canEmail ? resendSender(process.env.RESEND_API_KEY, ALERT_EMAIL) : null,
      money: (v, region) => formatPrice(v, REGIONS[region]),
      appUrl: process.env.RENDER_EXTERNAL_URL || "", // Render sets this itself
    })
  : null;
const withTracker = (handler) => async (req, res) => {
  if (!tracker) return res.status(503).json({ error: "Price tracking isn't set up on this server yet." });
  try {
    await handler(req, res);
  } catch (err) {
    console.error(err);
    res.status(err.status || 502).json({ error: err.status ? err.message : "Price tracking isn't responding. Try again in a minute." });
  }
};
const forApp = ({ region, ...item }) => ({ ...item, symbol: REGIONS[region].symbol, locale: REGIONS[region].locale });

app.get("/api/tracked", withTracker(async (_req, res) => res.json({ email: canEmail, items: (await tracker.list()).map(forApp) })));
app.post("/api/track", withTracker(async (req, res) => {
  const { title, url } = req.body || {};
  const region = regionOf(url);
  if (typeof title !== "string" || !title.trim() || !region) return res.status(400).json({ error: "Unknown product or store." });
  const page = pageKind(url) === "product" ? productUrl(url, url) || url : await findProduct(title, url, region);
  if (!page) return res.status(404).json({ error: "Couldn't find this product's own page, so its price can't be tracked." });
  res.json(forApp(await tracker.add({ url: page, title: title.trim().slice(0, 200), platform: platformOf(page), region })));
}));
app.delete("/api/track/:id", withTracker(async (req, res) => {
  if (!/^\d{1,9}$/.test(req.params.id)) return res.status(400).json({ error: "Unknown product." });
  await tracker.remove(Number(req.params.id));
  res.json({ ok: true });
}));
// Started once a day by .github/workflows/check-prices.yml. Its log is public, so the answer holds only counts.
app.post("/api/check-prices", withTracker(async (req, res) => {
  if (CHECK_TOKEN.length < 16) return res.status(503).json({ error: "Set CHECK_TOKEN (at least 16 characters) in the hosting settings." });
  if (!timingSafeEqual(sha(req.get("x-check-token") || ""), sha(CHECK_TOKEN))) {
    await new Promise((r) => setTimeout(r, 1000));
    return res.status(401).json({ error: "Wrong token." });
  }
  res.json(await tracker.check());
}));

// ---------- Search endpoint (streams NDJSON progress events) ----------
app.post("/api/search", async (req, res) => {
  const { query = "", image, region = "India", minRating = 4, minReviews = null, includeOffBrand = true, maxBudget } = req.body || {};
  if (!query.trim() && !image) return res.status(400).json({ error: "Enter a product name, description or image." });
  if (!TAVILY_KEY()) return res.status(400).json({ error: "Add your free Tavily key to the .env file (TAVILY_API_KEY=tvly-...) and restart." });

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  let aborted = false;
  res.on("close", () => (aborted = true));
  const send = (obj) => !aborted && res.write(JSON.stringify(obj) + "\n");
  const R = REGIONS[region] || REGIONS.India;
  const money = (v) => (v == null ? "See store" : formatPrice(v, R));

  // Same text search with the same filters in the last hour? Answer instantly.
  const cacheKey = image ? null : JSON.stringify([query.trim().toLowerCase(), region, minRating, minReviews, includeOffBrand, maxBudget || null]);
  const cachedResult = cacheKey && cacheGet(resultCache, cacheKey, RESULT_TTL);
  if (cachedResult) {
    send({ type: "status", text: "Showing results from a search in the last hour." });
    send({ type: "result", done: true, cached: true, data: cachedResult });
    return res.end();
  }

  try {
    // 1. Work out what we're looking for.
    let product = query.trim();
    let category = "";
    let searchQuery = product;
    if (image) {
      const m = /^data:image\/[a-z]+;base64,(.+)$/.exec(image);
      if (!m) throw new Error("Unsupported image.");
      send({ type: "status", text: "Looking at your photo…" });
      const id = await askModel({
        schema: IdentifySchema,
        messages: [{ role: "user", content: `Identify the product in this photo so it can be found in online shops. Read any text printed on it, and always include a printed size or capacity. Don't guess details you can't see.${product ? ` The shopper adds: "${product}".` : ""} Reply as JSON.`, images: [m[1]] }],
      });
      // Small vision models read the size but tend to leave it out of the name, so add it here.
      if (id.size && !sizesIn(id.product).length && sizesIn(id.size).length) {
        id.product = `${id.size} ${id.product}`;
        id.search_query = `${id.size} ${id.search_query}`;
      }
      product = product ? `${id.product} (${product})` : id.product;
      category = id.category;
      searchQuery = product ? `${id.search_query} ${query.trim()}`.trim() : id.search_query;
      send({ type: "status", text: `Identified: ${id.product}` });
    }
    if (aborted) return;

    // 2. Search: Amazon on its own, the other stores, the exact product everywhere, and independent reviews.
    const searches = [
      { kind: "listing", q: searchQuery, domains: R.stores.slice(0, 1) },
      { kind: "listing", q: searchQuery, domains: R.stores.slice(1) },
      { kind: "listing", q: `buy ${searchQuery} price ratings`, domains: R.stores },
      { kind: "review", q: `${searchQuery} review worth buying reddit`, domains: null },
    ].filter(Boolean);
    const where = (s) => (!s.domains ? "reviews" : s.domains.length === 1 ? s.domains[0] : s.domains.length === R.stores.length ? "all stores" : "other stores");
    searches.forEach((s) => send({ type: "search", text: `${s.q}, ${where(s)}` }));

    const results = await Promise.all(
      searches.map((s) =>
        tavily({
          query: s.q,
          search_depth: "basic",
          max_results: s.kind === "listing" ? 8 : 6,
          include_raw_content: s.kind === "listing" ? "text" : false,
          country: R.country,
          ...(s.domains ? { include_domains: s.domains } : {}),
        }).then((rs) => rs.map((r) => ({ ...r, kind: s.kind }))),
      ),
    );
    if (aborted) return;

    // 3. Read every page into individual listings.
    const seenUrl = new Set();
    const seenTitle = new Map();
    const listings = [];
    const reviews = [];
    for (const r of results.flat()) {
      if (seenUrl.has(r.url)) continue;
      seenUrl.add(r.url);
      if (r.kind === "review") { reviews.push(r); continue; }
      const page = { url: r.url, title: r.title, platform: platformOf(r.url) };
      const kind = pageKind(r.url);
      if (kind === "other") continue; // a store's home or category page isn't a product
      const text = squash(`${r.raw_content || r.content || ""}`);
      send({ type: "fetch", text: r.url });
      const found = kind === "search" ? parseListingPage(text, page, R) : [parseProductPage(text, page, R)];
      for (const l of found) {
        const name = l.title.toLowerCase().replace(/[^a-z0-9]/g, "");
        const key = `${l.platform}|${name.slice(0, 50)}`;
        const same = seenTitle.get(key);
        if (same) {
          // Already listed from a search page. If this is that exact item's own page, take its address.
          if (!same.l.direct && l.direct && same.name === name) Object.assign(same.l, { url: l.url, direct: true });
          continue;
        }
        seenTitle.set(key, { l, name });
        listings.push(l);
      }
    }
    if (!listings.length) throw new Error("No product listings found. Try a more specific name, or another region.");

    // 4. Apply the hard benchmarks in code.
    const wantedSizes = sizesIn(product.replace(BUDGET_WORDS, " "));
    const specs = wantedSpecs(product);
    const wantsAccessory = ACCESSORY.test(product);
    for (const l of listings) {
      // Wrong product: never shown, whatever it costs.
      l.match = matchScore(specs.terms, l.title);
      l.wrong =
        sizeMismatch(wantedSizes, l.title) ||
        conflicts(product, l.title).length > 0 ||
        specs.models.some((re) => !re.test(l.title)) ||
        (!wantsAccessory && isAccessory(l.title));
      // Right product, but does it meet the benchmarks?
      const p = [];
      const needed = minReviews ?? autoMinReviews(l.price, R.currency);
      l.unrated = l.rating == null || l.review_count == null;
      if (l.price == null) p.push("price not visible");
      if (l.rating != null && l.rating < minRating) p.push(`rating ${l.rating} below ${minRating}`);
      if (l.review_count != null && l.review_count < needed) p.push(`only ${l.review_count} rating${l.review_count === 1 ? "" : "s"}`);
      if (maxBudget && l.price != null && l.price > maxBudget) p.push("over budget");
      const sellerRating = Number(/seller rated (\d\.\d)/.exec(l.signals)?.[1] || 0);
      if (sellerRating && sellerRating < 3) p.push(`seller rated only ${sellerRating} out of 5`); // never left to the AI
      l.redFlags = fakeReviewSigns(l);
      if (l.redFlags.length >= 2) p.push(`possible fake reviews: ${l.redFlags.join(", ")}`);
      l.problems = p;
    }
    const byPrice = (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity);
    const right = listings.filter((l) => !l.wrong);
    const failing = right.filter((l) => l.problems.length && l.match >= 0.5).sort(byPrice);
    // Closest matches get checked first, then the cheapest among them, so a pricey product
    // isn't crowded out by cheaper things that only resemble it.
    const closest = (list, n) => list.sort((a, b) => Math.round(b.match * 4) - Math.round(a.match * 4) || byPrice(a, b)).slice(0, n).sort(byPrice);
    const passing = right.filter((l) => !l.problems.length && !l.unrated);
    const unrated = right.filter((l) => !l.problems.length && l.unrated && l.match >= 0.5);
    const toJudge = [...closest(passing, MAX_JUDGED), ...closest(unrated, GROQ_KEY ? 5 : 3)];
    send({ type: "status", text: `Read ${listings.length} listings; ${right.length} look like the right product.` });

    // 5. Build the result from code numbers + whatever the model has judged so far.
    const stores = [...new Set(listings.map((l) => l.platform))];
    const buildResult = (judgements, consensus, done) => {
      const offers = [];
      toJudge.forEach((l, i) => {
        const j = judgements.find((x) => x.id === i + 1);
        if (j && !j.relevant) return; // wrong product
        if (j?.is_off_brand && !includeOffBrand) return;
        const pending = !j && !done;
        const trust = j ? Math.max(0, Math.min(100, Math.round(j.trust_score))) : null;
        const problems = [];
        if (!j && done) problems.push("couldn't be checked");
        if (j && trust < 60) problems.push("seller trust is low");
        if (j?.review_authenticity === "low") problems.push("reviews look unreliable");
        if (l.unrated) problems.push("the store page didn't show its rating");
        const facts = `${l.unrated ? "Rating not visible" : `${l.rating}★ from ${l.review_count.toLocaleString(R.locale)} ratings`}${trust != null ? `, trust ${trust}/100` : ""}.`;
        offers.push({
          title: l.title,
          brand: brandOf(l.title),
          is_off_brand: Boolean(j?.is_off_brand),
          platform: l.platform,
          seller: l.seller,
          price: l.price,
          currency: R.currency,
          price_display: money(l.price),
          url: l.url,
          direct: l.direct,
          rating: l.rating,
          review_count: l.review_count,
          trust_score: trust,
          review_authenticity: l.unrated ? null : j?.review_authenticity || null,
          not_stated: j?.not_stated || "",
          unrated: l.unrated,
          few_ratings: !l.unrated && l.review_count < 100,
          authenticity_notes: [j?.note, l.signals && `Listing shows: ${l.signals}.`].filter(Boolean).join(" "),
          pros: [],
          cons: [],
          pending,
          meets_criteria: !pending && problems.length === 0,
          verdict: pending ? "Checking seller trust and reviews…" : problems.length ? `${facts} Falls short: ${problems.join(", ")}.` : facts,
        });
      });
      offers.sort((a, b) => {
        const rank = (o) => (o.meets_criteria ? 0 : o.pending ? 1 : 2);
        return rank(a) - rank(b) || byPrice(a, b);
      });

      // Cheaper listings that are the right product but failed on rating / reviews / budget.
      const cheapestGood = offers.find((o) => o.meets_criteria)?.price ?? Infinity;
      const rejected = failing
        .filter((l) => l.price != null && l.price < cheapestGood)
        .slice(0, 8)
        .map((l) => ({ title: l.title, platform: l.platform, price_display: money(l.price), url: l.url, direct: l.direct, reason: l.problems.join(", ") }));

      return {
        product_identified: product,
        search_summary: `Compared ${listings.length} listings from ${stores.join(", ")}. ${consensus || ""}`.trim(),
        offers,
        rejected,
        trust_checked: !done || !toJudge.length || judgements.length > 0,
        caveats: `Prices, ratings and rating counts were read directly from store pages. Trust and review checks by an AI model (${JUDGE_MODEL}), which can be wrong.`,
      };
    };

    // Show the price-sorted list right away; trust checks fill in below.
    send({ type: "result", done: !toJudge.length, data: buildResult([], "", !toJudge.length) });
    if (!toJudge.length) return;

    // 6. Let the local model judge relevance, trust and review authenticity, streaming each verdict to the page.
    let judged = { review_consensus: "", judgements: [] };
    {
      send({ type: "status", text: `Checking trust & reviews for ${toJudge.length} listings with ${JUDGE_MODEL}…` });
      const lines = toJudge
        .map((l, i) => {
          const off = l.mrp ? ` (list ${money(l.mrp)}, ${Math.round((1 - l.price / l.mrp) * 100)}% off)` : "";
          const seller = [l.seller && `seller ${l.seller}`, l.signals].filter(Boolean).join("; ");
          return `[${i + 1}] ${l.title} | ${l.platform} | ${money(l.price)}${off} | ${l.unrated ? "rating not visible" : `${l.rating}★ from ${l.review_count} ratings`}${seller ? ` | ${seller}` : ""}${l.redFlags.length ? ` | warning: ${l.redFlags.join(", ")}` : ""}`;
        })
        .join("\n");
      const reviewNotes = reviews.map((r) => `- ${r.title}: ${squash(r.content).slice(0, 300)}`).join("\n") || "none found";
      let shown = 0;
      judged = await askModel({
        model: JUDGE_MODEL,
        schema: JudgeSchema,
        onWait: (s) => send({ type: "status", text: `The free AI limit is busy. Checking trust in about ${s} seconds…` }),
        onText: (soFar) => {
          const items = completedItems(soFar, "judgements");
          if (items.length > shown) {
            shown = items.length;
            send({ type: "status", text: `Checked ${shown} of ${toJudge.length} listings…` });
            send({ type: "result", done: false, data: buildResult(items, "", false) });
          }
        },
        messages: [
          { role: "system", content: JUDGE_RULES },
          { role: "user", content: `Shopper wants: ${product}\n\nLISTINGS:\n${lines}\n\nINDEPENDENT REVIEW NOTES:\n${reviewNotes}` },
        ],
      }).catch((err) => {
        // Keep the prices on screen, marked as unchecked, rather than "checking" forever.
        send({ type: "result", done: true, data: buildResult([], "", true) });
        throw err;
      });
    }
    if (aborted) return;

    // 7. Final result (also remembered for an hour so repeating the search is instant).
    if (judged.review_consensus.split(/\s+/).length < 5) judged.review_consensus = ""; // drop one-word non-answers
    const final = buildResult(judged.judgements, judged.review_consensus, true);
    if (cacheKey) cacheSet(resultCache, cacheKey, final);
    send({ type: "result", done: true, data: final });
  } catch (err) {
    console.error(err);
    let text = err?.message || "Something went wrong.";
    if (/fetch failed|ECONNREFUSED/i.test(text)) text = GROQ_KEY ? "The server couldn't reach the search or AI service. Please try again." : "Can't reach Ollama or the internet. Make sure the Ollama app is running.";
    if (err instanceof z.ZodError || err instanceof SyntaxError) text = "The AI model returned something unreadable. Please try again.";
    send({ type: "error", text });
  } finally {
    res.end();
  }
});

const ready = () => console.log(`Pakka running on port ${PORT}: http://localhost:${PORT} (AI: ${GROQ_KEY ? "Groq" : "Ollama"}, ${JUDGE_MODEL})`);
if (HOSTED) app.listen(PORT, "0.0.0.0", ready);
else app.listen(PORT, ready);
