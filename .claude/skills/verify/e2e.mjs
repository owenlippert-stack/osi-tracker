// End-to-end check of the real Worker under `wrangler dev`. No Cloudflare account needed.
// Runs from a temporary copy without .dev.vars, and points the Slack webhook at a
// local fake, so it can never post to the real channel or touch the real KV.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const wrangler = join(
  dirname(createRequire(join(root, "package.json")).resolve("wrangler/package.json")),
  "bin/wrangler.js",
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (server) =>
  new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));

// Fake Slack: records every message it is sent.
const slack = [];
const fakeSlack = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => { slack.push(JSON.parse(body).text); res.end("ok"); });
});
const slackPort = await listen(fakeSlack);

const probe = createServer();
const port = await listen(probe);
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const key = "e2e-test-key";
const runAlert = `/run-alert?key=${key}`;

const dir = mkdtempSync(join(tmpdir(), "osi-verify-"));
for (const p of ["src", "public", "wrangler.toml"]) cpSync(join(root, p), join(dir, p), { recursive: true });
const csvPath = join(dir, "public/vdem_current.csv");
const originalCsv = readFileSync(csvPath, "utf8");

let log = "";
const dev = spawn(process.execPath, [
  wrangler, "dev", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0",
  "--test-scheduled", "--var", `SLACK_WEBHOOK_URL:http://127.0.0.1:${slackPort}/`,
  "--var", `RUN_ALERT_KEY:${key}`,
], {
  cwd: dir,
  detached: true, // own process group, so workerd is stopped too
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
});
dev.stdout.on("data", (d) => (log += d));
dev.stderr.on("data", (d) => (log += d));

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      got: ${detail}`}`);
}
const text = async (path) => (await fetch(base + path)).text();
async function waitFor(what, test) {
  for (let i = 0; i < 120; i++) {
    if (dev.exitCode !== null) break;
    if (await test().catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Gave up waiting for ${what}`);
}
async function useCsv(csv) {
  writeFileSync(csvPath, csv);
  await waitFor("the edited CSV to be served", async () => (await text("/vdem_current.csv")) === csv);
}

try {
  await waitFor("wrangler dev to start", async () => (await fetch(base)).ok);

  const page = await text("/?c=MMR");
  check("site serves the tracker page", page.includes('<select id="sel">'), page.slice(0, 200));
  const { countries } = JSON.parse(await text("/osi_selfscan.json"));
  check("tracker data has 179 countries", Object.keys(countries).length === 179, String(Object.keys(countries).length));

  const refused = await fetch(`${base}/run-alert`);
  check("the alert cannot be triggered without the key", refused.status === 403, `HTTP ${refused.status}`);
  let out = await text(runAlert);
  check("first run stores a baseline and stays silent", out.startsWith("First run") && slack.length === 0, out);
  out = await text(runAlert);
  check("unchanged data stays silent", out.startsWith("No breaches") && slack.length === 0, out);

  // Move Cambodia (monitored) by -1.6 in its first indicator column.
  const breachCsv = originalCsv.replace(/^(KHM,[^,]*,)([^,]*)/m, (_, head, v) => head + (Number(v) - 1.6).toFixed(1));
  await useCsv(breachCsv);
  out = await text(runAlert);
  check("a 1.6 drop posts exactly one Slack message", slack.length === 1, `${slack.length} messages; ${out}`);
  check("the message names Cambodia and deep-links to it", /▼ \*Cambodia\*.*[?&]c=KHM\|/.test(slack[0] ?? ""), slack[0]);
  out = await text(runAlert);
  check("the same breach is not repeated", slack.length === 1, out);

  // The cron handler must only act during the 9am hour in Toronto.
  await useCsv(originalCsv);
  const hour = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const expected = hour === 9 ? 2 : 1;
  const cron = await fetch(`${base}/__scheduled?cron=0+13+*+*+1-5`);
  await sleep(1000);
  check(`cron tick ${hour === 9 ? "posts at" : "is skipped outside"} 9am Toronto`, cron.ok && slack.length === expected, `HTTP ${cron.status}, ${slack.length} messages`);

  if (slack[0]) console.log(`\nSlack message as sent:\n${slack[0]}`);
} catch (err) {
  failed++;
  console.log(`FAIL  ${err.message}\n\nwrangler output:\n${log}`);
} finally {
  try { process.kill(-dev.pid, "SIGTERM"); } catch {}
  fakeSlack.close();
  await sleep(500);
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll end-to-end checks passed");
process.exit(failed ? 1 : 0);
