// Price tracking: saves the price of each product you track once a day, and emails you when one drops.
// Prices are kept in PostgreSQL (free on neon.com). Emails go through Resend's web address, because Render's
// free plan blocks normal email ports.

import pg from "pg";

export const MAX_TRACKED = 50; // 5 products use 1 Tavily credit a day, so this is at most about 300 credits a month
const DROP = 0.03; // ignore falls smaller than 3%, so tiny changes don't send an email

const amount = (s) => Number(String(s).replace(/,/g, ""));

// Today's price from a product page fetched through Tavily, or null if the page doesn't show one.
// Amazon pages fetched this way list other products first; the item's own price is in a "Product Summary" near the end.
export function readPrice(text, url, symbol, readProductPage) {
  if (!/(?:^|\.)amazon\./.test(new URL(url).hostname)) return readProductPage(text, url);
  const start = text.lastIndexOf("Product Summary:");
  if (start < 0) return null;
  const summary = text.slice(start).split(/Inclusive of all taxes|Purchasing options|Other sellers|About this item/i)[0];
  const sym = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of summary.matchAll(new RegExp(`(List Price:?|M\\.?R\\.?P\\.?:?|Was:?)?\\s*${sym}\\s?([\\d,]+(?:\\.\\d+)?)`, "gi"))) {
    const price = amount(m[2]);
    if (!m[1] && price > 0) return price;
  }
  return null;
}

// Is this price low enough, compared with the highest since the last email, to tell you about?
export const isDrop = (reference, price) => reference != null && price != null && price <= reference * (1 - DROP);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export function dropEmail(drops, appUrl) {
  const short = (t) => (t.length > 60 ? `${t.slice(0, 57).trimEnd()}...` : t);
  const line = (d) => `${d.now} (was ${d.was}, down ${d.percent}%)`;
  const big = (d) => (d.percent > 50 ? " That's a very big fall, so check the store page carefully." : "");
  const subject = drops.length === 1 ? `Price drop: ${short(drops[0].title)} is now ${drops[0].now}` : `${drops.length} price drops on Pakka`;
  const page = appUrl ? `${appUrl.replace(/\/$/, "")}/#tracked` : "";
  return {
    subject,
    text: `${drops.map((d) => `${d.title}\n${line(d)}.${big(d)}\n${d.url}`).join("\n\n")}\n\nPrices can change again before you buy.${page ? `\nSee the price history: ${page}` : ""}`,
    html: `${drops
      .map((d) => `<p style="margin:0 0 20px"><b>${esc(d.title)}</b><br><span style="font-size:20px">${esc(line(d))}</span><br>${esc(big(d))} <a href="${esc(d.url)}">View on ${esc(d.platform)}</a></p>`)
      .join("")}<p>Prices can change again before you buy.${page ? ` <a href="${esc(page)}">See the price history</a>` : ""}</p>`,
  };
}

export function resendSender(key, to) {
  return async (mail) => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      // Without a domain of your own, Resend only delivers to the address you signed up with.
      body: JSON.stringify({ from: "Pakka <onboarding@resend.dev>", to: [to], ...mail }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Resend error ${res.status}`);
  };
}

const TABLES = `
  CREATE TABLE IF NOT EXISTS tracked (
    id serial PRIMARY KEY,
    url text NOT NULL UNIQUE,
    title text NOT NULL,
    platform text NOT NULL,
    region text NOT NULL,
    reference_price numeric(14,2),  -- highest price since the last email; drops are measured from here
    checked_on date,                -- so a second run on the same day costs nothing
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS prices (
    tracked_id integer NOT NULL REFERENCES tracked(id) ON DELETE CASCADE,
    day date NOT NULL,
    price numeric(14,2) NOT NULL,
    PRIMARY KEY (tracked_id, day)
  );`;

// fetchPrices(items) -> Map of url -> price or null. sendEmail(mail) may be null when email isn't set up.
export function createTracker({ databaseUrl, fetchPrices, sendEmail, money, appUrl, today = () => new Date().toISOString().slice(0, 10) }) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 });
  pool.on("error", (err) => console.error("Database connection dropped:", err.message)); // Neon sleeps when idle; the next query reconnects
  let ready = null;
  const query = async (sql, params) => {
    ready ??= pool.query(TABLES).catch((err) => { ready = null; throw err; });
    await ready;
    return (await pool.query(sql, params)).rows;
  };

  async function list(id = null) {
    return query(
      `SELECT t.id, t.url, t.title, t.platform, t.region, to_char(t.created_at, 'YYYY-MM-DD') AS since,
              COALESCE(json_agg(json_build_object('day', to_char(p.day, 'YYYY-MM-DD'), 'price', p.price::float8) ORDER BY p.day)
                       FILTER (WHERE p.day IS NOT NULL), '[]') AS prices
         FROM tracked t LEFT JOIN prices p ON p.tracked_id = t.id
        WHERE $1::int IS NULL OR t.id = $1
        GROUP BY t.id ORDER BY t.id DESC`,
      [id],
    );
  }

  async function save(id, price) {
    if (price == null) return;
    await query("INSERT INTO prices (tracked_id, day, price) VALUES ($1, $2, $3) ON CONFLICT (tracked_id, day) DO UPDATE SET price = EXCLUDED.price", [id, today(), price]);
    await query("UPDATE tracked SET reference_price = GREATEST(reference_price, $2) WHERE id = $1", [id, price]);
  }

  async function add({ url, title, platform, region }) {
    const [known] = await query("SELECT id FROM tracked WHERE url = $1", [url]);
    if (!known) {
      const [{ count }] = await query("SELECT count(*)::int AS count FROM tracked");
      if (count >= MAX_TRACKED) throw Object.assign(new Error(`You're tracking ${MAX_TRACKED} products, which is the limit. Stop tracking one first.`), { status: 409 });
      const [row] = await query(
        "INSERT INTO tracked (url, title, platform, region, checked_on) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (url) DO NOTHING RETURNING id",
        [url, title, platform, region, today()],
      );
      if (row) {
        // The first price comes from the same page as the daily ones, so the chart compares like with like.
        const prices = await fetchPrices([{ url, region }]).catch((err) => { console.error(err); return null; });
        if (prices) await save(row.id, prices.get(url) ?? null);
        else await query("UPDATE tracked SET checked_on = NULL WHERE id = $1", [row.id]); // the daily check tries again
      }
    }
    const [{ id }] = await query("SELECT id FROM tracked WHERE url = $1", [url]);
    return (await list(id))[0];
  }

  const remove = (id) => query("DELETE FROM tracked WHERE id = $1", [id]);

  async function runCheck() {
    // Claim today's products in one step, so running twice doesn't spend credits twice.
    const due = await query("UPDATE tracked SET checked_on = $1 WHERE checked_on IS DISTINCT FROM $1 RETURNING id, url, region", [today()]);
    let priced = 0;
    if (due.length) {
      let prices;
      try {
        prices = await fetchPrices(due);
      } catch (err) {
        await query("UPDATE tracked SET checked_on = NULL WHERE id = ANY($1)", [due.map((d) => d.id)]);
        throw err;
      }
      for (const d of due) {
        const price = prices.get(d.url) ?? null;
        if (price != null) priced++;
        await save(d.id, price);
      }
    }
    return { checked: due.length, priced, ...(await sendDrops()) };
  }

  // Compares today's prices with the reference. It is only lowered once the email is accepted, so a failed email is retried.
  async function sendDrops() {
    if (!sendEmail) return { drops: 0, emailed: false };
    const rows = await query(
      `SELECT t.id, t.url, t.title, t.platform, t.region, t.reference_price::float8 AS reference, p.price::float8 AS price
         FROM tracked t JOIN prices p ON p.tracked_id = t.id AND p.day = $1 ORDER BY t.id`,
      [today()],
    );
    const drops = rows.filter((r) => isDrop(r.reference, r.price));
    if (!drops.length) return { drops: 0, emailed: false };
    await sendEmail(dropEmail(
      drops.map((r) => ({ title: r.title, url: r.url, platform: r.platform, was: money(r.reference, r.region), now: money(r.price, r.region), percent: Math.round((1 - r.price / r.reference) * 100) })),
      appUrl,
    ));
    for (const r of drops) await query("UPDATE tracked SET reference_price = $2 WHERE id = $1", [r.id, r.price]);
    return { drops: drops.length, emailed: true };
  }

  // Two requests at once share one check, so nothing is fetched or emailed twice.
  let running = null;
  const check = () => (running ??= runCheck().finally(() => (running = null)));

  return { list, add, remove, check, close: () => pool.end() };
}
