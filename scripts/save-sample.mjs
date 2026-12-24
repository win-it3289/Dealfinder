// Runs one real search on a running Pakka and saves the result for the "Try a sample search" button.
// Usage: node save-sample.mjs <address of your Pakka> "<what to search for>" [region]
// Costs the same as any search (about 4 Tavily credits). Needs nothing installed except Node.
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

const [address, query, region = "India"] = process.argv.slice(2);
if (!/^https?:\/\//.test(address || "") || !query) {
  console.error('Usage: node save-sample.mjs https://your-address.onrender.com "1 litre insulated steel water bottle"');
  process.exit(1);
}

// Asks for the passcode without showing it on screen. It is only sent to the address above and never saved.
function askPasscode() {
  if (process.env.APP_PASSCODE) return process.env.APP_PASSCODE;
  process.stdout.write("Passcode (it stays hidden as you type; press Enter if there isn't one): ");
  const hidden = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: hidden, terminal: true });
  return new Promise((resolve) => rl.question("", (answer) => { rl.close(); console.log(); resolve(answer.trim()); }));
}

async function run() {
  const passcode = await askPasscode();
  console.log("Searching. This can take a couple of minutes if the server was asleep…");
  const res = await fetch(new URL("/api/search", address), {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-passcode": encodeURIComponent(passcode) },
    body: JSON.stringify({ query, region, minRating: 4, minReviews: null, maxBudget: null, includeOffBrand: true }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `The server answered ${res.status}.`);

  const events = (await res.text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const failed = events.find((e) => e.type === "error");
  if (failed) throw new Error(failed.text);
  const data = events.findLast((e) => e.type === "result" && e.done)?.data;
  if (!data) throw new Error("The search ended without a finished result.");
  const winner = data.offers.find((o) => o.meets_criteria);
  if (!winner) throw new Error("The search worked, but no deal passed every check, so it wouldn't show Pakka well. Try another product.");

  const file = existsSync("public/index.html") ? "public/sample.json" : "sample.json";
  writeFileSync(file, JSON.stringify({ saved_at: new Date().toISOString(), query, region, data }, null, 2) + "\n");
  console.log(`Saved ${file}: ${data.offers.length} offers, winner ${winner.price_display} "${winner.title}"`);
}
run().catch((err) => {
  console.error(`Nothing was saved. ${err.cause ? "Couldn't reach that address." : err.message}`);
  process.exitCode = 1;
});
