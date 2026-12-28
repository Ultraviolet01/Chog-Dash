/*
 * Runs supabase/schema.sql on a real Postgres engine (PGlite, in-process) and drives it through
 * the Supabase store exactly as the server does. The fake fetch below plays Supabase's REST layer:
 * POST /rest/v1/rpc/<function> with JSON arguments -> select <function>(named args), JSON result.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { supabaseStore } = require("../lib/store.js");
const { createHandlers } = require("../lib/handlers.js");

const TYPES = { p_value: "jsonb", p_record: "jsonb", p_keys: "text[]", p_ttl: "integer", p_meters: "integer", p_n: "integer",
  p_week: "integer" };

async function setup() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, "../supabase/schema.sql"), "utf8"));
  const calls = [];
  const fakeFetch = async (url, opts) => {
    const m = url.match(/^https:\/\/proj\.supabase\.co\/rest\/v1\/rpc\/(dash_[a-z_]+)$/);
    assert.ok(m, "unexpected URL " + url);
    assert.strictEqual(opts.method, "POST");
    assert.strictEqual(opts.headers.apikey, "service-key");
    assert.strictEqual(opts.headers.authorization, undefined, "non-JWT keys go in apikey only");
    const args = JSON.parse(opts.body), names = Object.keys(args);
    calls.push(m[1]);
    const sql = "select " + m[1] + "(" + names.map((n, i) => n + " => $" + (i + 1) + "::" + (TYPES[n] || "text")).join(", ") + ") as r";
    const params = names.map(n => (TYPES[n] === "jsonb" ? JSON.stringify(args[n]) : args[n]));
    try {
      const r = await db.query(sql, params);
      return { ok: true, status: 200, text: async () => JSON.stringify(r.rows[0].r) };
    } catch (e) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ message: e.message }) };
    }
  };
  return { db, calls, store: supabaseStore("https://proj.supabase.co/", "service-key", fakeFetch) };
}

test("supabase store: key-value, set-if-missing, expiry and multi-get", async () => {
  const { store } = await setup();
  assert.strictEqual(await store.get("missing"), null);
  await store.set("a", { x: 1 });
  assert.deepStrictEqual(await store.get("a"), { x: 1 });
  await store.set("a", "replaced", 600);
  assert.strictEqual(await store.get("a"), "replaced");
  assert.strictEqual(await store.setNX("once", 1, 600), true);
  assert.strictEqual(await store.setNX("once", 2, 600), false, "second set-if-missing fails");
  assert.strictEqual(await store.get("once"), 1);
  await store.set("u:1", "Alice");
  assert.deepStrictEqual(await store.mget(["u:1", "nope", "a"]), ["Alice", null, "replaced"]);
  await store.del("a");
  assert.strictEqual(await store.get("a"), null);
  // Expiry: a 1-second key disappears, and set-if-missing can then reuse it
  await store.setNX("short", "first", 1);
  await new Promise(r => setTimeout(r, 1200));
  assert.strictEqual(await store.get("short"), null);
  assert.strictEqual(await store.setNX("short", "second", 600), true);
});

test("supabase store: errors from Supabase are reported, not swallowed", async () => {
  const bad = supabaseStore("https://proj.supabase.co", "k", async () => ({ ok: false, status: 401, text: async () => '{"message":"Invalid API key"}' }));
  await assert.rejects(bad.get("x"), /Storage error 401: Invalid API key/);
  const missing = supabaseStore("https://proj.supabase.co", "k", async () => ({ ok: false, status: 404, text: async () => '{"code":"PGRST202","message":"Could not find the function"}' }));
  await assert.rejects(missing.week(1).top(5), /not set up: run supabase\/schema.sql/);
  let headers;
  await supabaseStore("https://p.supabase.co", "eyJlegacy", async (u, o) => { headers = o.headers; return { ok: true, status: 200, text: async () => "null" }; }).get("x");
  assert.strictEqual(headers.authorization, "Bearer eyJlegacy", "legacy JWT keys also sent as bearer");
  const down = supabaseStore("https://proj.supabase.co", "k", async () => { throw new Error("ECONNREFUSED"); });
  await assert.rejects(down.get("x"), /Storage unreachable/);
});

test("supabase store: weekly boards are separate, keep the longest run, and earlier runs win ties", async () => {
  const { store, db } = await setup();
  const rec = (pilot, meters) => ({ pilot, meters });
  const w1 = store.week(2950), w2 = store.week(2951);
  assert.deepStrictEqual([await w1.top(10), await w1.rank("a"), await w1.best("a")], [[], null, null]);
  assert.strictEqual(await w1.updateBest("a", 500, rec("a", 500)), true);
  await w1.updateBest("b", 500, rec("b", 500));
  await w1.updateBest("c", 900, rec("c", 900));
  assert.strictEqual(await w1.updateBest("c", 800, rec("c", 800)), false, "a shorter run doesn't replace the best");
  await w2.updateBest("b", 100, rec("b", 100));
  assert.deepStrictEqual((await w1.top(10)).map(r => r.pilot), ["c", "a", "b"], "a set 500 first, so a is above b");
  assert.strictEqual((await w1.top(1)).length, 1);
  assert.deepStrictEqual((await w2.top(10)).map(r => r.pilot), ["b"], "another week is its own board");
  assert.deepStrictEqual([await w1.rank("a"), await w1.rank("b"), await w1.rank("z")], [2, 2, null]);
  assert.deepStrictEqual(await w1.best("c"), rec("c", 900));
  await store.pushRun({ runId: "r1", status: "validated" });
  assert.strictEqual((await db.query("select count(*)::int as n from dash_runs")).rows[0].n, 1);
});

test("the schema can be run again without losing data", async () => {
  const { store, db } = await setup();
  await store.set("a", 1);
  await db.exec(fs.readFileSync(path.join(__dirname, "../supabase/schema.sql"), "utf8"));
  assert.strictEqual(await store.get("a"), 1);
});

test("full game flow on the Supabase schema: names, runs, leaderboard", async () => {
  const { store } = await setup();
  let t = Date.UTC(2026, 9, 14, 12);
  const h = createHandlers({ store, secret: "s", now: () => t });
  const alice = (await h.pilotSet({ body: { name: "Alice" } })).token;
  await assert.rejects(h.pilotSet({ body: { name: "ALICE" } }), /taken/);
  const bob = (await h.pilotSet({ body: { name: "Bobby" } })).token;
  assert.strictEqual((await h.pilotSet({ body: { name: "Bob" }, token: bob })).name, "Bob");
  await h.pilotSet({ body: { name: "Bobby" } });   // freed by the rename
  const fly = async (token, meters) => {
    const { runId } = await h.runStart({ token });
    t += 30000;
    const body = { runId, meters, durationMs: 29000 };
    const r = await h.runFinish({ body, token });
    await assert.rejects(h.runFinish({ body, token }), /already submitted/);
    return r;
  };
  assert.strictEqual((await fly(alice, 350)).rank, 1);
  const r = await fly(bob, 300);
  assert.deepStrictEqual([r.status, r.rank], ["validated", 2]);
  await fly(alice, 10);
  const { code } = await h.codeNew({ token: bob });
  await h.save({ body: { save: { best: 300 } }, token: bob });
  const back = await h.restore({ body: { code } });
  assert.deepStrictEqual([back.name, back.save], ["Bob", { best: 300 }]);
  const lb = await h.leaderboard({ token: bob });
  assert.deepStrictEqual(lb.entries.map(e => [e.rank, e.name, e.meters, e.mine]), [[1, "Alice", 350, false], [2, "Bob", 300, true]]);
  assert.deepStrictEqual(lb.me, { rank: 2, name: "Bob", meters: 300 });
});
