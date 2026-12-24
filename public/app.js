const $ = (id) => document.getElementById(id);
let imageData = null;

// ---------- Install as an app (Android Chrome) ----------
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; $("install").hidden = false; });
window.addEventListener("appinstalled", () => ($("install").hidden = true));
$("install").addEventListener("click", async () => { $("install").hidden = true; await installPrompt?.prompt(); installPrompt = null; });

// ---------- Passcode (only when the server asks for one) ----------
let passcode = "";
try { passcode = localStorage.getItem("df-passcode") || ""; } catch {}
function showLock(msg) {
  $("lock").hidden = false;
  $("form").hidden = true;
  $("intro").hidden = true;
  $("lockError").textContent = msg || "";
  $("lockError").hidden = !msg;
}
$("lock").addEventListener("submit", async (e) => {
  e.preventDefault();
  const entered = $("passcode").value.trim();
  try {
    const r = await fetch("/api/unlock", { method: "POST", headers: { "x-passcode": encodeURIComponent(entered) } });
    if (!r.ok) return showLock(r.status === 401 ? "That passcode isn't right." : "The server isn't responding. Try again in a minute.");
  } catch { return showLock("Can't reach the server. Check your connection."); }
  passcode = entered;
  try { localStorage.setItem("df-passcode", passcode); } catch {}
  $("lock").hidden = true;
  $("form").hidden = false;
  $("intro").hidden = false;
});

// ---------- Setup ----------
// A free server sleeps when idle and takes about a minute to wake.
const waking = setTimeout(() => ($("modelTag").textContent = "Waking the server, up to a minute…"), 2500);
fetch("/api/health")
  .then((r) => r.json())
  .then((h) => {
    clearTimeout(waking);
    if (h.locked && !passcode) showLock();
    const todo = [];
    if (h.online) {} // AI runs on Groq, nothing to install
    else if (!h.ollama) todo.push("Start the <b>Ollama</b> app (install it from ollama.com if needed).");
    else if (!h.modelReady) todo.push(`Download the model: run <code>ollama pull ${h.model}</code>`);
    if (!h.tavily) todo.push(h.hosted ? "Add <code>TAVILY_API_KEY</code> in the hosting settings." : 'Add a free Tavily key (tavily.com, no card) to <code>.env</code> as <code>TAVILY_API_KEY=tvly-…</code>, then restart.');
    if (todo.length) {
      $("setup").innerHTML = `<strong>Finish setup</strong><ul>${todo.map((t) => `<li>${t}</li>`).join("")}</ul>`;
      $("setup").hidden = false;
    }
    $("modelTag").textContent = `${h.online ? "Trust checks by " : "Runs locally on "}${h.model}`;
  })
  .catch(() => {
    clearTimeout(waking);
    $("modelTag").textContent = "Can't reach the server. Check your connection and reopen.";
  });
fetch("/api/regions")
  .then((r) => r.json())
  .then((regions) => {
    $("region").innerHTML = regions.map((r) => `<option>${r}</option>`).join("");
    try {
      const saved = localStorage.getItem("df-region");
      if (saved && regions.includes(saved)) $("region").value = saved;
    } catch {}
    updateFilterSummary();
  })
  .catch(() => {});
$("region").addEventListener("change", (e) => {
  try { localStorage.setItem("df-region", e.target.value); } catch {}
});
function updateFilterSummary() {
  const rating = Number($("minRating").value).toFixed(1);
  $("ratingOut").textContent = rating;
  const budget = $("maxBudget").value ? `, up to ${Number($("maxBudget").value).toLocaleString()}` : "";
  $("filterSummary").textContent = `${$("region").value || "India"}, ${rating}+ stars${$("minReviews").value === "" ? "" : `, ${Number($("minReviews").value)}+ ratings`}${budget}`;
}
document.querySelector(".filters").addEventListener("input", updateFilterSummary);
updateFilterSummary();
document.querySelector(".ideas").addEventListener("click", (e) => {
  if (e.target.tagName !== "BUTTON") return;
  $("query").value = e.target.textContent;
  $("query").focus();
});

// ---------- Image input (click, drag & drop, or paste) ----------
const MAX_SIDE = 1400; // downscale big photos before upload

function loadImage(file) {
  if (!file || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      imageData = c.toDataURL("image/jpeg", 0.88);
      $("preview").src = imageData;
      $("preview").hidden = false;
      $("dropIcon").hidden = true;
      $("clearImg").hidden = false;
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
function clearImage() {
  imageData = null;
  $("file").value = "";
  $("preview").hidden = true;
  $("dropIcon").hidden = false;
  $("clearImg").hidden = true;
}
$("file").addEventListener("change", (e) => loadImage(e.target.files[0]));
$("clearImg").addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); clearImage(); });
const drop = $("drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => loadImage(e.dataTransfer.files[0]));
document.addEventListener("paste", (e) => {
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) loadImage(item.getAsFile());
});
$("query").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("form").requestSubmit(); }
});

// ---------- Search ----------
$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const query = $("query").value.trim();
  if (!query && !imageData) return showError("Type a product name or description, or add a photo.");

  $("go").disabled = true;
  sampleDate = "";
  $("error").hidden = true;
  $("results").innerHTML = "";
  $("log").innerHTML = "";
  $("progress").hidden = false;
  document.body.classList.add("searched");
  setStatus("Starting…");

  try {
    const res = await fetch("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-passcode": encodeURIComponent(passcode) },
      body: JSON.stringify({
        query,
        image: imageData,
        region: $("region").value,
        minRating: Number($("minRating").value),
        minReviews: $("minReviews").value === "" ? null : Number($("minReviews").value),
        maxBudget: $("maxBudget").value ? Number($("maxBudget").value) : null,
        includeOffBrand: $("offBrand").checked,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (res.status === 401) showLock("Your passcode has changed. Enter the new one.");
      throw new Error(body.error || `Request failed (${res.status})`);
    }

    // Read newline-delimited JSON events as they stream in.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let gotResult = false;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === "status") setStatus(ev.text);
        else if (ev.type === "search") addLog("Search", ev.text);
        else if (ev.type === "fetch") addLog("Reading", prettyUrl(ev.text));
        else if (ev.type === "error") throw new Error(ev.text);
        else if (ev.type === "result") {
          // Arrives first with prices only, then again each time a trust check finishes.
          gotResult = true;
          render(ev.data, ev.done);
          if (ev.done) $("progress").hidden = true;
        }
      }
    }
    if (!gotResult) throw new Error("The search ended without results. Please try again.");
    $("progress").hidden = true;
  } catch (err) {
    $("progress").hidden = true;
    showError(err.message);
  } finally {
    $("go").disabled = false;
  }
});

// ---------- Sample: one real search saved earlier. Nothing is looked up, so it works without the passcode. ----------
let sampleDate = ""; // set while the sample is on screen
$("sample").addEventListener("click", async () => {
  $("sample").disabled = true;
  $("error").hidden = true;
  try {
    const res = await fetch("/sample.json");
    if (!res.ok) throw new Error();
    const saved = await res.json();
    if ($("go").disabled) return; // a live search was started meanwhile
    sampleDate = new Date(saved.saved_at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
    render(saved.data);
    document.body.classList.add("searched");
    window.scrollTo(0, 0);
  } catch {
    showError("The sample couldn't be loaded. Check your connection and try again.");
  } finally {
    $("sample").disabled = false;
  }
});

function setStatus(t) { $("statusText").textContent = t; }
function addLog(kind, text) {
  const li = document.createElement("li");
  li.innerHTML = `<b>${kind}</b>`;
  li.append(text);
  $("log").prepend(li);
  setStatus(kind === "Search" ? "Searching marketplaces…" : "Reading product pages…");
}
function showError(msg) { $("error").textContent = msg; $("error").hidden = false; }
function prettyUrl(u) { try { const x = new URL(u); return x.hostname.replace(/^www\./, "") + x.pathname.slice(0, 40); } catch { return u; } }

// ---------- Rendering ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : "#");

const REVIEWS = { high: ["good", "Reviews look real"], medium: ["", "Reviews look mixed"], low: ["bad", "Reviews look fake"] };

function render(data, done = true) {
  const good = data.offers.filter((o) => o.meets_criteria);
  const pending = data.offers.filter((o) => o.pending);
  const unchecked = data.trust_checked === false; // the AI step failed, so there are prices but no verdicts
  const weak = data.offers.filter((o) => !o.meets_criteria && !o.pending && !o.unrated);
  const unrated = data.offers.filter((o) => o.unrated && !o.pending);
  // Name a winner only once no cheaper listing is still being checked.
  const cheapestPending = Math.min(...pending.map((o) => o.price ?? Infinity));
  const winner = good[0] && (good[0].price ?? Infinity) <= cheapestPending ? good[0] : null;
  const others = winner ? good.slice(1) : good;

  const out = [];
  if (sampleDate) out.push(`<div class="panel saved"><strong>Saved sample from ${esc(sampleDate)}</strong>This is a real search saved on that day, not a live one. Prices and ratings may have changed.</div>`);
  out.push(`<div class="found"><h2>${esc(data.product_identified)}</h2><p>${esc(data.search_summary)}</p></div>`);
  if (winner) out.push(winnerTag(winner, good[1]));
  else if (done) out.push(`<div class="panel">${esc(nothingPassed(data, unrated))}</div>`);

  if (others.length) out.push(`<h2 class="group">${winner ? "Also pakka" : "Passed so far"}</h2>`, ...others.map(offerRow));
  if (unrated.length) out.push(`<h2 class="group">Right product, not fully checked</h2>`, ...unrated.map(offerRow));
  if (pending.length) out.push(`<h2 class="group">Checking sellers and reviews</h2>`, ...pending.map(offerRow));
  if (weak.length) out.push(`<h2 class="group">${unchecked ? "Trust not checked yet" : "Didn't make the cut"}</h2>`, ...weak.map(offerRow));
  if (data.rejected?.length) {
    out.push(`<h2 class="group">${winner ? "Cheaper, but we'd skip these" : "Right product, but we'd skip these"}</h2><ul class="rejects">${data.rejected
      .map((r) => `<li><s>${esc(r.price_display)}</s><a class="clamp" ${linkTo(r)} target="_blank" rel="noopener noreferrer">${esc(r.title)}</a><span class="why">${esc(sentence(r.reason))}</span></li>`)
      .join("")}</ul>`);
  }
  out.push(`<p class="note">${esc(data.caveats)} Prices change often, so check the store before you buy.</p>`);
  $("results").classList.toggle("settled", done);
  $("results").innerHTML = out.join("");
}

// Say why there's no winner, rather than always blaming the filters.
function nothingPassed(data, unrated) {
  if (data.trust_checked === false) return "These are the right products with good ratings, but the trust checks didn't run, so there's no pick yet. Search again in a minute.";
  if (unrated.length) return "We found the right product, but these stores didn't show its ratings. Check the reviews on the store page before you buy.";
  if (data.rejected?.length || data.offers.length) return "We found the right product, but no deal had good enough ratings to recommend. The ones we found are below.";
  return "We couldn't find this exact product with a price in these stores. Try the brand and model name, or leave out a detail.";
}


// ---------- Opening a product ----------
// Some listings come without the product's own address. Tapping one looks it up (1 Tavily credit), then opens it.
// If it can't be found, the store search opens instead and the button says so.
const lookedUp = new Map(); // store search address -> the product's address, or null if not found
const isDirect = (o) => o.direct !== false || Boolean(lookedUp.get(o.url));
const noLookup = (o) => Boolean(sampleDate) || lookedUp.has(o.url); // the sample never looks anything up
const linkText = (o) => `${isDirect(o) ? "View" : noLookup(o) ? "Search" : "Find"} on ${esc(o.platform)}`;
const linkTo = (o) =>
  `href="${safeUrl(lookedUp.get(o.url) || o.url)}"${o.direct === false && !noLookup(o) ? ` data-find="${esc(o.title)}" data-store="${esc(o.platform)}"` : ""}`;

$("results").addEventListener("click", async (e) => {
  const a = e.target.closest("a[data-find]");
  if (!a) return;
  e.preventDefault();
  if (a.getAttribute("aria-busy")) return;
  const search = a.getAttribute("href");
  const isButton = !a.classList.contains("clamp");
  a.setAttribute("aria-busy", "true");
  if (isButton) a.textContent = "Finding it…";
  let url = null;
  let answered = false;
  try {
    const res = await fetch("/api/find", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-passcode": encodeURIComponent(passcode) },
      body: JSON.stringify({ title: a.dataset.find, url: search }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) { url = (await res.json()).url; answered = true; }
  } catch {}
  if (answered) lookedUp.set(search, url);
  // The list may have been redrawn while waiting, so update every copy of this link on the page.
  for (const link of document.querySelectorAll("#results a[data-find]")) {
    if (link !== a && link.getAttribute("href") !== search) continue;
    link.removeAttribute("aria-busy");
    if (!link.classList.contains("clamp")) link.textContent = `${url ? "View" : "Search"} on ${link.dataset.store}`;
    link.setAttribute("aria-label", `${url ? "View" : "Search"} on ${link.dataset.store}: ${link.dataset.find}`);
    if (url) link.href = url;
    link.removeAttribute("data-find"); // the next tap opens it straight away
  }
  // Phones only allow this for a few seconds after a tap. If it's blocked, the updated button opens it.
  const tab = window.open(url || search, "_blank");
  if (tab) tab.opener = null;
});

const sentence = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const store = (o) => `${esc(o.platform)}${o.seller ? `, sold by ${esc(o.seller)}` : ""}`;
function facts(o) {
  const [cls, text] = REVIEWS[o.review_authenticity] || ["", "Reviews not checked"];
  return `<ul class="facts">
    ${o.unrated ? "<li>Rating not shown by the store</li>" : ""}
    ${o.few_ratings ? "<li>Few ratings</li>" : ""}
    ${o.rating != null ? `<li>★ ${o.rating}${o.review_count != null ? ` from ${o.review_count.toLocaleString()}` : ""}</li>` : ""}
    ${o.pending ? "<li>Checking…</li>" : o.unrated ? "" : `<li class="${cls}">${text}</li>`}
    ${o.trust_score != null ? `<li>Trust ${o.trust_score}/100</li>` : ""}
    ${o.is_off_brand ? "<li>Lesser-known brand</li>" : ""}
  </ul>`;
}
const confirm = (o) => (o.not_stated && !o.pending ? `<p class="confirm">Title doesn't mention ${esc(o.not_stated)}, so check the listing.</p>` : "");
const why = (o) => (o.authenticity_notes ? `<details class="more"><summary>What we checked</summary><p>${esc(o.authenticity_notes)}</p></details>` : "");

function winnerTag(o, next) {
  const gap = next ? next.price - o.price : 0;
  const saving = gap > 0 ? `${o.price_display.replace(/[\d.,\s]+/, "")}${gap.toLocaleString(undefined, { maximumFractionDigits: 2 })} less than the next one that passed` : "The cheapest one that passed";
  return `<article class="winner">
    <span class="stamp">Pakka</span>
    <div class="price">${esc(o.price_display)}</div>
    <p class="saving">${esc(saving)}</p>
    <h3>${esc(o.title)}</h3>
    <div class="store">${store(o)}</div>
    ${facts(o)}
    ${confirm(o)}
    <a class="btn" ${linkTo(o)} target="_blank" rel="noopener noreferrer">${linkText(o)}</a>
    ${why(o)}
  </article>`;
}

function offerRow(o) {
  const fail = o.trust_score != null && !o.pending && !o.unrated && !o.meets_criteria ? /Falls short: (.*)$/.exec(o.verdict)?.[1] : "";
  return `<article class="offer ${o.pending ? "pending" : ""}">
    <div class="price">${esc(o.price_display)}</div>
    <div class="info">
      <h3 class="clamp" title="${esc(o.title)}">${esc(o.title)}</h3>
      <div class="store">${store(o)}</div>
      ${facts(o)}
      ${confirm(o)}
      ${fail ? `<p class="reason">${esc(sentence(fail))}</p>` : ""}
      ${o.pending ? "" : why(o)}
    </div>
    <a class="view${isDirect(o) ? "" : " search"}" ${linkTo(o)} target="_blank" rel="noopener noreferrer" aria-label="${linkText(o)}: ${esc(o.title)}">${isDirect(o) ? "View" : linkText(o)}</a>
  </article>`;
}
