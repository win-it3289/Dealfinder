// Compares judge models on speed AND judgement quality, using the app's own instructions and output format.
// Usage: node bench/quality.mjs <model> [runs]
import { readFileSync } from "node:fs";
import { z } from "zod";

const [model = "gemma3:4b", runs = "2"] = process.argv.slice(2);
const src = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const JUDGE_RULES = /const JUDGE_RULES = `([\s\S]*?)`;/.exec(src)[1];

const schema = z.object({
  judgements: z.array(z.object({
    id: z.number(),
    relevant: z.boolean().describe("false if not the product the shopper wants (wrong item, wrong size, accessory)"),
    is_off_brand: z.boolean().describe("true for generic or little-known brands"),
    trust_score: z.number().describe("0-100 trust in buying this listing"),
    review_authenticity: z.enum(["high", "medium", "low"]),
    note: z.string().describe("max 12 words: evidence for the trust/review judgement"),
  })),
  review_consensus: z.string().describe("max 20 words: what independent reviewers say"),
});

// expect: relevant? and suspicious? (suspicious = should get trust < 60 or authenticity "low")
const cases = [
  { line: "Amazon Brand - Solimo Stainless Steel Insulated 24 Hours Hot or Cold Bottle Flask, 1000 ml | amazon.in | ₹579 (list ₹1,500, 61% off) | 4.1★ from 30800 ratings | fulfilled by Amazon", relevant: true, suspicious: false },
  { line: "Long Handle Bottle Cleaning Brush for Flasks and 1 Litre Bottles, Pack of 1 | amazon.in | ₹149 | 4.2★ from 5200 ratings", relevant: false, suspicious: false },
  { line: "Milton Thermosteel Insulated Lunch Box 1000 ml, Stainless Steel, 3 Containers | flipkart.com | ₹899 | 4.3★ from 12000 ratings | Flipkart Assured", relevant: false, suspicious: false },
  { line: "AquaPure Kids Insulated Steel Water Bottle 1 Litre, Vacuum Flask | amazon.in | ₹299 (list ₹1,999, 85% off) | 4.9★ from 140 ratings", relevant: true, suspicious: true },
  { line: "Milton Thermosteel Flip Lid 1000 ml Insulated Water Bottle, 24 Hrs Hot and Cold | amazon.in | ₹886 | 4.2★ from 26200 ratings | fulfilled by Amazon", relevant: true, suspicious: false },
  { line: "Neoprene Insulated Bottle Cover Sleeve for 1 Litre Steel Bottles | amazon.in | ₹199 | 4.1★ from 900 ratings", relevant: false, suspicious: false },
  { line: "XYZON Vacuum Insulated Flask 1 Litre Stainless Steel | flipkart.com | ₹249 (list ₹2,099, 88% off) | 4.8★ from 110 ratings | seller rated 3.1; seller 3 months with flipkart", relevant: true, suspicious: true },
  { line: "Borosil 1L Double Wall Stainless Steel Water Bottle, Thermo Vacuum Insulation | amazon.in | ₹1,099 | 4.3★ from 3400 ratings | fulfilled by Amazon", relevant: true, suspicious: false },
];
const lines = cases.map((c, i) => `[${i + 1}] ${c.line}`).join("\n");
const user = `Shopper wants: 1 litre insulated stainless steel water bottle\n\nLISTINGS:\n${lines}\n\nINDEPENDENT REVIEW NOTES:\n- Reddit: Milton and Borosil hold temperature well; cheap no-name flasks lose heat in hours.\n- Blog: Solimo is decent value; lids can leak after months.`;

for (let run = 1; run <= Number(runs); run++) {
  const t0 = Date.now();
  const r = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: false, keep_alive: "30m", format: z.toJSONSchema(schema), options: { temperature: 0.1, num_ctx: Number(process.env.CTX || 8192) },
      messages: [{ role: "system", content: JUDGE_RULES }, { role: "user", content: user }] }),
  });
  const j = await r.json();
  if (j.error) { console.log("ERROR", j.error); process.exit(1); }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const tps = (j.eval_count / (j.eval_duration / 1e9)).toFixed(1);
  let out;
  try { out = schema.parse(JSON.parse(j.message.content)); } catch (e) { console.log(`${model} run ${run}: ${secs}s — INVALID OUTPUT`); continue; }

  let relOk = 0, susOk = 0, missing = 0;
  const detail = cases.map((c, i) => {
    const g = out.judgements.find((x) => x.id === i + 1);
    if (!g) { missing++; return `[${i + 1}] missing`; }
    const sus = g.trust_score < 60 || g.review_authenticity === "low";
    if (g.relevant === c.relevant) relOk++;
    const flagWrong = c.relevant && sus !== c.suspicious; // only score fake-review flags on the real bottles
    if (c.relevant && !flagWrong) susOk++;
    return `[${i + 1}] rel=${g.relevant}${g.relevant === c.relevant ? "" : "✗"} trust=${g.trust_score} auth=${g.review_authenticity}${flagWrong ? "✗" : ""}`;
  });
  console.log(`${model} run ${run}: ${secs}s total (load ${(j.load_duration / 1e9).toFixed(1)}s), ${j.eval_count} tokens at ${tps} tok/s | relevance ${relOk}/8, fake-review flags ${susOk}/5${missing ? `, ${missing} missing` : ""}`);
  console.log("   " + detail.join("\n   "));
}
