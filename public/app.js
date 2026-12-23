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
    $("modelTag").textContent = `${h.online ? "AI: " : "Runs locally on "}${h.model}`;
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
  })
  .catch(() => {});
$("region").addEventListener("change", (e) => {
  try { localStorage.setItem("df-region", e.target.value); } catch {}
});
$("minRating").addEventListener("input", (e) => ($("ratingOut").textContent = Number(e.target.value).toFixed(1)));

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
  $("error").hidden = true;
  $("results").innerHTML = "";
  $("log").innerHTML = "";
  $("progress").hidden = false;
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
        minReviews: Number($("minReviews").value) || 0,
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

function render(data, done = true) {
  const out = [];
  out.push(`<div class="card summary">
    <h2>${esc(data.product_identified)}</h2>
    <p>${esc(data.search_summary)}</p>
    ${data.caveats ? `<p>⚠ ${esc(data.caveats)}</p>` : ""}
  </div>`);

  const good = data.offers.filter((o) => o.meets_criteria);
  const pending = data.offers.filter((o) => o.pending);
  const weak = data.offers.filter((o) => !o.meets_criteria && !o.pending);
  // "Best value" only once no cheaper listing is still being checked.
  const cheapestPending = Math.min(...pending.map((o) => o.price ?? Infinity));
  const bestConfirmed = good[0] && (good[0].price ?? Infinity) <= cheapestPending;

  out.push(`<div class="section-title">Meets all benchmarks · ${good.length}</div>`);
  if (!good.length && done) out.push(`<div class="card meta">No offer passed every benchmark. Try lowering the minimum rating/reviews, or a broader description.</div>`);
  if (!good.length && !done) out.push(`<div class="card meta">Checking the cheapest listings first…</div>`);
  good.forEach((o, i) => out.push(offerCard(o, i === 0 && bestConfirmed)));

  if (pending.length) {
    out.push(`<div class="section-title">Checking seller trust &amp; reviews · ${pending.length}</div>`);
    pending.forEach((o) => out.push(offerCard(o, false)));
  }

  if (weak.length) {
    out.push(`<div class="section-title">Found but falls short · ${weak.length}</div>`);
    weak.forEach((o) => out.push(offerCard(o, false)));
  }
  if (data.rejected?.length) {
    out.push(`<div class="section-title">Cheaper listings we rejected · ${data.rejected.length}</div>
      <div class="card rejected"><ul>${data.rejected
        .map((r) => `<li><a href="${safeUrl(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a> · ${esc(r.platform)} · ${esc(r.price_display)} — <span class="why">${esc(r.reason)}</span></li>`)
        .join("")}</ul></div>`);
  }
  out.push(`<p class="meta" style="text-align:center;margin-top:18px">Prices and ratings change often. Check the final price on the store before buying.</p>`);
  $("results").innerHTML = out.join("");
}

function offerCard(o, best) {
  const authClass = { high: "good", medium: "mid", low: "bad" }[o.review_authenticity] || "";
  const trust = o.trust_score == null ? null : Math.max(0, Math.min(100, Math.round(o.trust_score)));
  const tags = [
    best ? `<span class="tag best">Best value</span>` : "",
    o.rating != null ? `<span class="tag ${o.rating >= 4 ? "good" : "mid"}">★ ${o.rating}${o.review_count != null ? ` · ${o.review_count.toLocaleString()} ratings` : ""}</span>` : "",
    o.pending
      ? `<span class="tag checking"><span class="dot"></span>Checking trust &amp; reviews</span>`
      : `<span class="tag ${authClass}">Reviews: ${esc(o.review_authenticity || "unknown")} authenticity</span>`,
    trust != null ? `<span class="tag">Trust ${trust}<span class="bar"><i style="width:${trust}%"></i></span></span>` : "",
    o.is_off_brand ? `<span class="tag">Off-brand · ${esc(o.brand)}</span>` : `<span class="tag">${esc(o.brand)}</span>`,
  ].join("");
  const list = (arr) => (arr?.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  return `<article class="card offer ${best ? "best" : ""} ${o.pending ? "pending" : o.meets_criteria ? "" : "fail"}">
    <div>
      <h3><a href="${safeUrl(o.url)}" target="_blank" rel="noopener noreferrer">${esc(o.title)}</a></h3>
      <div class="meta">${esc(o.platform)}${o.seller ? ` · sold by ${esc(o.seller)}` : ""}</div>
    </div>
    <div class="price">${esc(o.price_display)}</div>
    <a class="go" href="${safeUrl(o.url)}" target="_blank" rel="noopener noreferrer">View on ${esc(o.platform)} →</a>
    <div class="tags">${tags}</div>
    <p class="verdict">${esc(o.verdict)}</p>
    <details><summary>Why we trust (or don't trust) this</summary>
      <p>${esc(o.authenticity_notes)}</p>
      ${o.pros?.length ? `<strong>Pros</strong>${list(o.pros)}` : ""}
      ${o.cons?.length ? `<strong>Cons</strong>${list(o.cons)}` : ""}
    </details>
  </article>`;
}
