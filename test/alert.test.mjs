// Failure-path and edge-case tests for the breach alert.
// Run: npm test
//
// These drive the real Worker in src/worker.js through its fetch() and
// scheduled() handlers. KV, assets and the network are in-memory fakes, and any
// request to an unexpected URL throws, so nothing can reach Slack.
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.js";

const WEBHOOK = "https://slack.invalid/webhook";
const KEY = "testkey123";
const DATA_URL = "https://data.invalid/vdem.csv";
const NINE_AM_EDT = "2026-07-15T13:00:00Z";
const NINE_AM_EST = "2026-01-14T14:00:00Z";

const realFetch = globalThis.fetch;
let slackPosts;
let slackReply;
let dataReply;

beforeEach(() => {
  slackPosts = [];
  slackReply = () => new Response("ok");
  dataReply = () => { throw new Error("DATA_CSV_URL was not expected to be fetched"); };
  globalThis.fetch = async (url, init) => {
    if (url === WEBHOOK) {
      slackPosts.push({ method: init.method, ...JSON.parse(init.body) });
      return slackReply();
    }
    if (url === DATA_URL) return dataReply();
    throw new Error(`Unexpected network request: ${url}`);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

/** One-indicator CSV: csv(["KHM", "Cambodia", 0.9], ...) */
function csv(...rows) {
  return ["ISO3,Country,v2psoppaut", ...rows.map(r => r.join(","))].join("\n");
}

function makeEnv({ data = "", status = 200, snapshot, ...vars } = {}) {
  const store = new Map();
  if (snapshot !== undefined) {
    store.set("latest", typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot));
  }
  return {
    THRESHOLD: "1.5",
    SITE_BASE: "https://site.invalid/index.html",
    SLACK_WEBHOOK_URL: WEBHOOK,
    RUN_ALERT_KEY: KEY,
    SNAPSHOT: {
      get: async key => store.get(key) ?? null,
      put: async (key, value) => { store.set(key, value); },
    },
    ASSETS: { fetch: async () => new Response(data, { status }) },
    ...vars,
    saved: () => (store.has("latest") ? JSON.parse(store.get("latest")) : null),
  };
}

const requestAlert = (env, query) =>
  worker.fetch(new Request(`https://site.invalid/run-alert${query}`), env);

async function runManual(env) {
  return (await requestAlert(env, `?key=${KEY}`)).text();
}

async function runCron(env, isoTime) {
  mock.timers.enable({ apis: ["Date"], now: new Date(isoTime) });
  const pending = [];
  await worker.scheduled({}, env, { waitUntil: p => pending.push(p) });
  await Promise.all(pending);
}

const cambodia = value => ({ KHM: { v2psoppaut: value } });

// ---- Normal operation ----

test("first run stores a baseline and stays silent", async () => {
  const env = makeEnv({ data: csv(["KHM", "Cambodia", 0.9]) });
  assert.match(await runManual(env), /First run/);
  assert.deepEqual(env.saved(), cambodia(0.9));
  assert.equal(slackPosts.length, 0);
});

test("a breach is posted to Slack and the baseline advances", async () => {
  const env = makeEnv({ data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9) });
  assert.match(await runManual(env), /Posted 1 breach/);
  assert.equal(slackPosts.length, 1);
  assert.equal(slackPosts[0].method, "POST");
  assert.match(slackPosts[0].text, /▼ \*Cambodia\* — `v2psoppaut` 0\.90 → -0\.70 \(-1\.60\)/);
  assert.match(slackPosts[0].text, /https:\/\/site\.invalid\/index\.html\?c=KHM/);
  assert.deepEqual(env.saved(), cambodia(-0.7));
});

test("several breaches go out in a single message", async () => {
  const env = makeEnv({
    data: csv(["KHM", "Cambodia", 3], ["CAN", "Canada", 1]),
    snapshot: { KHM: { v2psoppaut: 1 }, CAN: { v2psoppaut: 3 } },
  });
  await runManual(env);
  assert.equal(slackPosts.length, 1);
  assert.match(slackPosts[0].text, /▲ \*Cambodia\*.*\(\+2\.00\)/);
  assert.match(slackPosts[0].text, /▼ \*Canada\*.*\(-2\.00\)/);
});

test("without a webhook the breach is reported as a dry run", async () => {
  const env = makeEnv({
    data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9), SLACK_WEBHOOK_URL: undefined,
  });
  assert.match(await runManual(env), /\[dry-run\][\s\S]*Cambodia/);
  assert.equal(slackPosts.length, 0);
});

// ---- Threshold edges ----

for (const [was, now, expected] of [
  [1, 2.5, 1],
  [2.5, 1, 1],
  [1, 2.49, 0],
  [2.49, 1, 0],
]) {
  test(`threshold 1.5: ${was} → ${now} gives ${expected} alert(s)`, async () => {
    const env = makeEnv({ data: csv(["KHM", "Cambodia", now]), snapshot: cambodia(was) });
    await runManual(env);
    assert.equal(slackPosts.length, expected);
  });
}

test("a shift of exactly 1.5 alerts despite floating-point rounding", async () => {
  const env = makeEnv({ data: csv(["KHM", "Cambodia", 2.3]), snapshot: cambodia(0.8) });
  await runManual(env);
  assert.equal(slackPosts.length, 1);
});

test("THRESHOLD is configurable and defaults to 1.5", async () => {
  const input = { data: csv(["KHM", "Cambodia", 2]), snapshot: cambodia(1) };
  await runManual(makeEnv({ ...input, THRESHOLD: undefined }));
  assert.equal(slackPosts.length, 0);
  await runManual(makeEnv({ ...input, THRESHOLD: "1" }));
  assert.equal(slackPosts.length, 1);
});

test("an unreadable THRESHOLD does not switch alerts off", async () => {
  const env = makeEnv({
    data: csv(["KHM", "Cambodia", 4]), snapshot: cambodia(0), THRESHOLD: "high",
  });
  await runManual(env);
  assert.equal(slackPosts.length, 1);
});

// ---- Failed data fetches ----

test("a network error on the data URL keeps the snapshot and posts nothing", async () => {
  const env = makeEnv({ snapshot: cambodia(0.9), DATA_CSV_URL: DATA_URL });
  dataReply = () => { throw new TypeError("network down"); };
  await assert.rejects(runManual(env), /network down/);
  assert.deepEqual(env.saved(), cambodia(0.9));
  assert.equal(slackPosts.length, 0);
});

/** Runs the alert, tolerating a throw: either way the snapshot must survive. */
async function assertSnapshotSurvives(env) {
  await runManual(env).catch(() => {});
  assert.deepEqual(env.saved(), cambodia(0.9));
  assert.equal(slackPosts.length, 0);
}

test("an HTTP error from the data URL keeps the snapshot", async () => {
  dataReply = () => new Response("Internal Server Error", { status: 500 });
  await assertSnapshotSurvives(makeEnv({ snapshot: cambodia(0.9), DATA_CSV_URL: DATA_URL }));
});

test("a missing bundled CSV keeps the snapshot", async () => {
  await assertSnapshotSurvives(makeEnv({ data: "Not Found", status: 404, snapshot: cambodia(0.9) }));
});

// ---- Malformed data ----

for (const [label, data] of [
  ["an empty file", ""],
  ["an HTML page", "<!doctype html>\n<html><body>Sign in</body></html>"],
  ["a header with no rows", "ISO3,Country,v2psoppaut"],
]) {
  test(`${label} instead of CSV keeps the snapshot`, async () => {
    await assertSnapshotSurvives(makeEnv({ data, snapshot: cambodia(0.9) }));
  });
}

test("blank and non-numeric cells are skipped without hiding other breaches", async () => {
  const env = makeEnv({
    data: csv(["KHM", "Cambodia", ""], ["CAN", "Canada", "n/a"], ["IND", "India", 0]),
    snapshot: { KHM: { v2psoppaut: 3 }, CAN: { v2psoppaut: 3 }, IND: { v2psoppaut: 3 } },
  });
  assert.match(await runManual(env), /Posted 1 breach/);
  assert.match(slackPosts[0].text, /India/);
});

test("CRLF line endings, lowercase codes and short rows are tolerated", async () => {
  const env = makeEnv({
    data: "ISO3,Country,v2psoppaut\r\nCAN\r\n khm ,Cambodia,-0.7\r\n",
    snapshot: cambodia(0.9),
  });
  assert.match(await runManual(env), /Posted 1 breach/);
});

test("countries outside the monitored list never alert", async () => {
  const env = makeEnv({ data: csv(["FRA", "France", 0]), snapshot: { FRA: { v2psoppaut: 4 } } });
  assert.match(await runManual(env), /No breaches/);
  assert.equal(slackPosts.length, 0);
});

test("a country with no prior value is recorded without an alert", async () => {
  const env = makeEnv({
    data: csv(["KHM", "Cambodia", 0.9], ["CAN", "Canada", 3.7]), snapshot: cambodia(0.9),
  });
  assert.match(await runManual(env), /No breaches/);
  assert.deepEqual(env.saved().CAN, { v2psoppaut: 3.7 });
});

test("a corrupt snapshot fails loudly instead of posting", async () => {
  const env = makeEnv({ data: csv(["KHM", "Cambodia", 0.9]), snapshot: "{not json" });
  await assert.rejects(runManual(env), SyntaxError);
  assert.equal(slackPosts.length, 0);
});

// ---- Failed Slack posts ----

for (const [label, reply] of [
  ["Slack rejects the message", () => new Response("no_service", { status: 404 })],
  ["Slack is unreachable", () => { throw new TypeError("network down"); }],
]) {
  test(`when ${label}, the next run sends the breach again`, async () => {
    const env = makeEnv({ data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9) });
    slackReply = reply;
    await runManual(env).catch(() => {});
    slackReply = () => new Response("ok");
    await runManual(env);
    assert.equal(slackPosts.length, 2);
  });
}

test("a message Slack rejected is not reported as posted", async () => {
  const env = makeEnv({ data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9) });
  slackReply = () => new Response("no_service", { status: 404 });
  const outcome = await runManual(env).catch(err => String(err));
  assert.doesNotMatch(outcome, /^Posted/);
});

// ---- Schedule guard ----

for (const [label, time, expected] of [
  ["9am in summer", NINE_AM_EDT, 1],
  ["10am in summer", "2026-07-15T14:00:00Z", 0],
  ["9am in winter", NINE_AM_EST, 1],
  ["8am in winter", "2026-01-14T13:00:00Z", 0],
]) {
  test(`cron at ${label} Toronto time sends ${expected} alert(s)`, async () => {
    const env = makeEnv({ data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9) });
    await runCron(env, time);
    assert.equal(slackPosts.length, expected);
    assert.deepEqual(env.saved(), cambodia(expected ? -0.7 : 0.9));
  });
}

test("the cron schedule covers Monday to Friday", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const crons = JSON.parse(config.match(/^crons = (\[.*\])/m)[1]);
  for (const cron of crons) assert.match(cron, / (2-6|mon-fri)$/i);
});

// ---- Key check on /run-alert ----

for (const [label, query, vars] of [
  ["no key", "", {}],
  ["an empty key", "?key=", {}],
  ["a wrong key", "?key=nope", {}],
  ["no key when none is configured", "", { RUN_ALERT_KEY: undefined }],
  ["an empty key when the configured one is empty", "?key=", { RUN_ALERT_KEY: "" }],
  ["the text 'undefined' when none is configured", "?key=undefined", { RUN_ALERT_KEY: undefined }],
]) {
  test(`/run-alert refuses ${label} and changes nothing`, async () => {
    const env = makeEnv({
      data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9), ...vars,
    });
    const res = await requestAlert(env, query);
    assert.equal(res.status, 403);
    assert.ok(!(await res.text()).includes(KEY));
    assert.deepEqual(env.saved(), cambodia(0.9));
    assert.equal(slackPosts.length, 0);
  });
}

test("the scheduled alert works when no key is configured", async () => {
  const env = makeEnv({
    data: csv(["KHM", "Cambodia", -0.7]), snapshot: cambodia(0.9), RUN_ALERT_KEY: undefined,
  });
  await runCron(env, NINE_AM_EDT);
  assert.equal(slackPosts.length, 1);
});

test("ordinary page requests are served from assets and never run the alert", async () => {
  const env = makeEnv({ data: "page", snapshot: cambodia(0.9) });
  const res = await worker.fetch(new Request("https://site.invalid/index.html"), env);
  assert.equal(await res.text(), "page");
  assert.deepEqual(env.saved(), cambodia(0.9));
  assert.equal(slackPosts.length, 0);
});
