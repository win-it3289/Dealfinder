// Price tracking: the "Track price" buttons on results, and the Tracked page with a price chart for each product.
// Uses $, esc, safeUrl, passcode, lookedUp and showLock from app.js. That loads after this file, so they are only used inside functions.

let trackingOn = false;
let tracked = null; // { email, items }, or null until loaded
const trackState = new Map(); // address shown in the results -> { status: "adding" | "tracked" | "error", text }

async function trackApi(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { "Content-Type": "application/json", "x-passcode": encodeURIComponent(passcode) } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) showLock("Enter your passcode to see tracked prices.");
  if (!res.ok) throw new Error(body.error || "Price tracking isn't responding. Try again in a minute.");
  return body;
}

function enableTracking() {
  trackingOn = true;
  $("trackedLink").hidden = false;
  loadTracked();
}
async function loadTracked() {
  if (!trackingOn || !$("lock").hidden) return;
  try {
    tracked = await trackApi("/api/tracked");
    renderTracked();
    refreshTrackButtons();
  } catch (err) {
    if (!tracked) $("tracked").innerHTML = `<h1>Tracked prices</h1><p>${esc(err.message)}</p>`;
  }
}

// ---------- Track price buttons ----------
const trackKey = (o) => `${o.url}|${o.title}`;
function stateOf(url, title) {
  const page = lookedUp.get(url) || url;
  if (tracked?.items.some((i) => i.url === page)) return { status: "tracked" };
  return trackState.get(trackKey({ url, title })) || { status: "" };
}
const trackLabel = { "": "Track price", adding: "Reading today's price…", tracked: "Tracking price ✓", error: "Track price" };
function trackButton(o) {
  if (!trackingOn) return "";
  const { status, text } = stateOf(o.url, o.title);
  return `<button type="button" class="track" data-url="${esc(o.url)}" data-title="${esc(o.title)}" aria-label="${trackLabel[status]}: ${esc(o.title)}"${status === "adding" || status === "tracked" ? " disabled" : ""}>${trackLabel[status]}</button>${status === "error" ? `<p class="track-error" role="alert">${esc(text)}</p>` : ""}`;
}
// Results are redrawn while a search runs, so buttons are updated from the saved state, not held on to.
function refreshTrackButtons() {
  for (const b of document.querySelectorAll("#results .track")) {
    if (b.nextElementSibling?.classList.contains("track-error")) b.nextElementSibling.remove();
    b.outerHTML = trackButton({ url: b.dataset.url, title: b.dataset.title });
  }
}
document.getElementById("results").addEventListener("click", async (e) => {
  const b = e.target.closest(".track");
  if (!b) return;
  const { url, title } = b.dataset;
  const key = trackKey({ url, title });
  const set = (status, text) => { trackState.set(key, { status, text }); refreshTrackButtons(); };
  set("adding");
  try {
    const item = await trackApi("/api/track", { method: "POST", body: JSON.stringify({ title, url: lookedUp.get(url) || url }) });
    tracked ??= { email: true, items: [] };
    tracked.items = [item, ...tracked.items.filter((i) => i.id !== item.id)];
    renderTracked();
    set("tracked");
  } catch (err) {
    set("error", err.message);
  }
});

// ---------- Tracked page (#tracked, so the phone's Back button returns to the search) ----------
function showPage() {
  const on = location.hash === "#tracked";
  document.body.classList.toggle("show-tracked", on);
  document.getElementById("tracked").hidden = !on;
  const link = document.getElementById("trackedLink");
  link.textContent = on ? "Back to search" : "Tracked";
  link.setAttribute("href", on ? "#" : "#tracked");
  if (on) { window.scrollTo(0, 0); loadTracked(); }
}
window.addEventListener("hashchange", showPage);
showPage();

const priceOf = (i, v) => `${i.symbol}${v.toLocaleString(i.locale, { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
const dayOf = (d, year = false) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

function renderTracked() {
  const { items, email } = tracked;
  const intro = !items.length
    ? "Nothing yet. Search for a product, then tap Track price under it."
    : `Prices are checked once a day. ${email ? "You'll get an email when one drops by 3% or more." : "Emails are off until the email settings are added on the server."}`;
  $("tracked").innerHTML = `<h1>Tracked prices</h1><p>${intro}</p>${items.map(itemCard).join("")}`;
  for (const el of $("tracked").querySelectorAll(".chart")) addHover(el, items.find((i) => i.id === Number(el.dataset.id)));
}

function itemCard(i) {
  const p = i.prices;
  const last = p.at(-1);
  const low = p.length ? p.reduce((a, b) => (b.price <= a.price ? b : a)) : null;
  const change = p.length > 1 ? last.price - p[0].price : 0;
  const stats = !last
    ? "<li>The store page didn't show a price. Pakka tries again every day.</li>"
    : `<li>${dayOf(last.day)}</li>${p.length > 1
      ? `<li>Lowest ${esc(priceOf(i, low.price))} on ${dayOf(low.day)}</li><li>${change ? `${esc(priceOf(i, Math.abs(change)))} ${change < 0 ? "less" : "more"} than on ${dayOf(p[0].day)}` : `Same as on ${dayOf(p[0].day)}`}</li>`
      : "<li>The chart starts with the next daily price</li>"}`;
  return `<article class="item">
    <h2 class="clamp">${esc(i.title)}</h2>
    ${last ? `<p class="now">${esc(priceOf(i, last.price))}</p>` : ""}
    <ul class="stats">${stats}</ul>
    ${p.length > 1 ? chart(i) : ""}
    <div class="actions">
      <a class="view" href="${safeUrl(i.url)}" target="_blank" rel="noopener noreferrer">View on ${esc(i.platform)}</a>
      <button type="button" class="track" data-stop="${i.id}" aria-label="Stop tracking: ${esc(i.title)}">Stop tracking</button>
    </div>
    ${p.length > 1 ? `<details class="more"><summary>All saved prices</summary><div class="days"><table><tr><th>Day</th><th>Price</th></tr>${[...p].reverse().map((x) => `<tr><td>${dayOf(x.day, true)}</td><td>${esc(priceOf(i, x.price))}</td></tr>`).join("")}</table></div></details>` : ""}
  </article>`;
}

document.getElementById("tracked").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-stop]");
  if (!b) return;
  if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Tap again to stop and delete its history"; return; }
  b.disabled = true;
  try {
    const id = Number(b.dataset.stop);
    await trackApi(`/api/track/${id}`, { method: "DELETE" });
    tracked.items = tracked.items.filter((i) => i.id !== id);
    trackState.clear();
    renderTracked();
    refreshTrackButtons();
  } catch (err) {
    b.disabled = false;
    b.textContent = err.message;
  }
});

// ---------- Chart: one line per product, days along the bottom ----------
const W = 340, H = 164, LEFT = 4, RIGHT = 336, TOP = 26, BOTTOM = 136;
function scale(i) {
  const t = i.prices.map((p) => Date.parse(p.day));
  const v = i.prices.map((p) => p.price);
  // A flat price sits in the middle; a small wobble isn't stretched to look like a crash.
  const mid = (Math.max(...v) + Math.min(...v)) / 2;
  const half = Math.max((Math.max(...v) - Math.min(...v)) / 2, mid * 0.05);
  const x = (n) => LEFT + 6 + ((t[n] - t[0]) / (t.at(-1) - t[0])) * (RIGHT - LEFT - 12);
  const y = (price) => BOTTOM - 26 - ((price - (mid - half)) / (2 * half)) * (BOTTOM - TOP - 34); // leaves room for the lowest price under its dot
  return i.prices.map((p, n) => ({ ...p, x: x(n), y: y(p.price) }));
}
function chart(i) {
  const pts = scale(i);
  const last = pts.at(-1);
  const low = pts.reduce((a, b) => (b.price <= a.price ? b : a));
  const high = pts.reduce((a, b) => (b.price > a.price ? b : a));
  const anchor = (p) => (p.x < 50 ? "start" : p.x > W - 50 ? "end" : "middle");
  const label = (p, dy) => `<text x="${p.x.toFixed(1)}" y="${(p.y + dy).toFixed(1)}" text-anchor="${anchor(p)}">${esc(priceOf(i, p.price))}</text>`;
  const dot = (p) => `<circle class="dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5"/>`;
  return `<div class="chart" data-id="${i.id}" tabindex="0" role="group" aria-label="Price history from ${dayOf(pts[0].day)} to ${dayOf(last.day)}. Lowest ${esc(priceOf(i, low.price))}, highest ${esc(priceOf(i, high.price))}. Use the arrow keys to read each day.">
    <svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
      <line class="grid-line" x1="${LEFT}" x2="${RIGHT}" y1="${BOTTOM}" y2="${BOTTOM}"/>
      <polyline class="line" points="${pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}"/>
      ${dot(last)}${low === last ? "" : dot(low)}
      ${high.price > low.price ? label(high, -10) + label(low, 19) : ""}
      <text x="${LEFT}" y="${H - 8}">${dayOf(pts[0].day)}</text>
      <text x="${RIGHT}" y="${H - 8}" text-anchor="end">${dayOf(last.day)}</text>
      <g class="at" visibility="hidden"><line class="hair" y1="${TOP - 6}" y2="${BOTTOM}"/><circle class="dot" r="5"/></g>
    </svg>
    <div class="tip" hidden></div>
  </div>`;
}
// Touch, move the mouse, or use the arrow keys to read the price on any day.
function addHover(el, item) {
  const pts = scale(item);
  const at = el.querySelector(".at");
  const tip = el.querySelector(".tip");
  let n = pts.length - 1;
  const show = () => {
    const p = pts[n];
    at.setAttribute("visibility", "visible");
    at.querySelector("line").setAttribute("x1", p.x);
    at.querySelector("line").setAttribute("x2", p.x);
    at.querySelector("circle").setAttribute("cx", p.x);
    at.querySelector("circle").setAttribute("cy", p.y);
    const strong = document.createElement("b");
    strong.textContent = priceOf(item, p.price);
    tip.replaceChildren(strong, dayOf(p.day));
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(el.clientWidth - half * 2, Math.max(0, (p.x / W) * el.clientWidth - half))}px`;
  };
  const hide = () => { at.setAttribute("visibility", "hidden"); tip.hidden = true; };
  const point = (e) => {
    const box = el.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    n = pts.reduce((best, p, k) => (Math.abs(p.x - x) < Math.abs(pts[best].x - x) ? k : best), 0);
    show();
  };
  el.addEventListener("pointermove", point);
  el.addEventListener("pointerdown", point);
  el.addEventListener("pointerleave", hide);
  el.addEventListener("focus", () => { if (el.matches(":focus-visible")) show(); });
  el.addEventListener("blur", hide);
  el.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    n = Math.min(pts.length - 1, Math.max(0, n + step));
    show();
  });
}
