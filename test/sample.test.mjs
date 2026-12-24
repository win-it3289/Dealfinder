import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

const SAMPLE = new URL("../public/sample.json", import.meta.url);

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
// The real server with a passcode set. The keys are fake, so it can't use any allowance.
async function startServer(t) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: String(port), RENDER: "", APP_PASSCODE: "test-passcode", TAVILY_API_KEY: "fake", GROQ_API_KEY: "fake" },
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => { child.stdout.once("data", resolve); child.once("exit", () => reject(new Error("server didn't start"))); });
  return `http://127.0.0.1:${port}`;
}

test("live search, find and unlock still need the passcode", async (t) => {
  const base = await startServer(t);
  await Promise.all(["/api/search", "/api/find", "/api/unlock"].map(async (path) => {
    const res = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401, path);
  }));
});

test("the sample opens without the passcode", async (t) => {
  const base = await startServer(t);
  const res = await fetch(`${base}/sample.json`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), JSON.parse(readFileSync(SAMPLE, "utf8")));
});

test("the sample is a dated, finished search with a winner", () => {
  const s = JSON.parse(readFileSync(SAMPLE, "utf8"));
  assert.ok(Date.parse(s.saved_at) <= Date.now(), "has a real date");
  assert.ok(s.query && s.data.product_identified);
  assert.ok(s.data.trust_checked && s.data.offers.every((o) => !o.pending));
  assert.ok(s.data.offers.some((o) => o.meets_criteria));
});
