const test = require("node:test");
const assert = require("node:assert");
const { createHandlers } = require("../lib/handlers.js");
const { memoryStore } = require("../lib/store.js");
const { dispatch, ROUTES } = require("../lib/http.js");
const Rules = require("../js/rules.js");

function setup() {
  let t = Date.UTC(2026, 9, 14, 12);
  const now = () => t;
  const store = memoryStore(now);
  const h = createHandlers({ store, secret: "test-secret", now });
  const pilot = async name => (await h.pilotSet({ body: { name } })).token;
  const advance = ms => { t += ms; };
  // Starts a run, waits, and submits it
  async function fly(token, meters, durationMs = 29000) {
    const { runId } = await h.runStart({ token });
    advance(durationMs + 1000);
    return h.runFinish({ body: { runId, meters, durationMs }, token });
  }
  return { h, store, pilot, fly, advance, now, setTime: v => { t = v; } };
}
const status = async p => { try { await p; return 200; } catch (e) { return e.status; } };

test("full flow: pick a name, fly, get ranked", async () => {
  const { h, pilot, fly } = setup();
  const alice = await pilot("Alice"), bob = await pilot("Bob");
  const r = await fly(alice, 300);
  assert.deepStrictEqual([r.status, r.meters, r.rank], ["validated", 300, 1]);
  assert.strictEqual((await fly(bob, 400)).rank, 1);
  assert.strictEqual((await fly(alice, 100)).rank, 2, "a shorter run keeps the pilot's best");
  const lb = await h.leaderboard({ token: alice });
  assert.deepStrictEqual(lb.entries, [{ rank: 1, name: "Bob", meters: 400, mine: false }, { rank: 2, name: "Alice", meters: 300, mine: true }]);
  assert.deepStrictEqual(lb.me, { rank: 2, name: "Alice", meters: 300 });
});

test("the board is public; me is only for a known pilot", async () => {
  const { h, pilot, fly } = setup();
  const alice = await pilot("Alice"), bob = await pilot("Bob");
  await fly(alice, 300);
  const pub = await h.leaderboard();
  assert.deepStrictEqual([pub.entries.length, pub.entries[0].mine, pub.me], [1, false, null]);
  assert.deepStrictEqual((await h.leaderboard({ token: bob })).me, { rank: null, name: "Bob" });
  assert.strictEqual((await h.leaderboard({ token: "garbage" })).me, null, "a bad token is ignored");
  assert.ok(!JSON.stringify(pub).includes("pilot"), "pilot IDs are never sent out");
});

test("pilot names: checked, unique whatever the letter case, and freed by a rename", async () => {
  const { h, pilot, fly } = setup();
  for (const bad of ["ab", "1ace", "has space", "x".repeat(17), "<b>hi</b>", "", null])
    assert.strictEqual(await status(h.pilotSet({ body: { name: bad } })), 400, String(bad));
  assert.strictEqual(await status(h.pilotSet({ body: null })), 400);
  const alice = await pilot("Ace_1"), bob = await pilot("Bob");
  assert.strictEqual(await status(h.pilotSet({ body: { name: "ACE_1" }, token: bob })), 409);
  assert.strictEqual(await status(h.pilotSet({ body: { name: "ace_1" } })), 409, "nor by a new pilot");
  assert.strictEqual((await h.pilotSet({ body: { name: "ace_1" }, token: alice })).name, "ace_1", "the owner can change its case");
  await fly(alice, 200);
  await h.pilotSet({ body: { name: "Rocket" }, token: alice });
  assert.strictEqual((await h.leaderboard()).entries[0].name, "Rocket", "a rename shows on past runs");
  assert.strictEqual((await h.pilotSet({ body: { name: "Ace_1" }, token: bob })).name, "Ace_1", "the old name is free again");
});

test("ranked runs need a valid pilot token", async () => {
  const { h, pilot } = setup();
  const token = await pilot("Alice");
  assert.strictEqual(await status(h.runStart({})), 401);
  assert.strictEqual(await status(h.runStart({ token: token.slice(0, -2) + "xx" })), 401);
  assert.strictEqual(await status(h.runStart({ token: "a.b" })), 401);
  const other = createHandlers({ store: memoryStore(), secret: "test-secret" });
  assert.strictEqual(await status(other.runStart({ token })), 401, "a pilot the server doesn't know");
  assert.throws(() => createHandlers({ store: memoryStore() }), /SESSION_SECRET/);
});

test("implausible runs are rejected, stored with the reason, and not ranked", async () => {
  const { h, store, pilot, advance } = setup();
  const token = await pilot("Alice");
  const cases = [
    [{ meters: 100000, durationMs: 29000 }, /not possible/],
    [{ meters: 100, durationMs: 120000 }, /longer than the session/],
    [{ meters: -1, durationMs: 29000 }, /Invalid distance/],
    [{ meters: 1.5, durationMs: 29000 }, /Invalid distance/],
    [{ meters: "100", durationMs: 29000 }, /Invalid distance/],
    [{ meters: 100, durationMs: 0 }, /Invalid run time/],
  ];
  for (const [body, re] of cases) {
    const { runId } = await h.runStart({ token });
    advance(30000);
    const r = await h.runFinish({ body: { runId, ...body }, token });
    assert.strictEqual(r.status, "rejected");
    assert.match(r.reason, re);
  }
  assert.strictEqual(store._runs.filter(r => r.status === "rejected" && r.reason).length, cases.length);
  assert.strictEqual((await h.leaderboard()).entries.length, 0);
});

test("a run is submitted once, by its own pilot, before it expires", async () => {
  const { h, pilot, advance } = setup();
  const alice = await pilot("Alice"), bob = await pilot("Bob");
  const { runId } = await h.runStart({ token: alice });
  advance(30000);
  const body = { runId, meters: 100, durationMs: 29000 };
  assert.strictEqual(await status(h.runFinish({ body, token: bob })), 403);
  assert.strictEqual(await status(h.runFinish({ body, token: alice })), 200);
  assert.strictEqual(await status(h.runFinish({ body, token: alice })), 409);
  assert.strictEqual(await status(h.runFinish({ body: { ...body, runId: "nope" }, token: alice })), 400);
  const late = await h.runStart({ token: alice });
  advance(7 * 3600e3);
  assert.strictEqual(await status(h.runFinish({ body: { ...body, runId: late.runId }, token: alice })), 404);
});

test("the board is weekly, and a run counts for the week it took off in", async () => {
  const { h, pilot, fly, advance, setTime, now } = setup();
  const alice = await pilot("Alice");
  await fly(alice, 300);
  const week = Rules.weekOf(now());
  setTime(Date.UTC(2026, 9, 18, 23, 59, 40));   // Sunday, 20 s before the reset
  assert.strictEqual((await fly(alice, 350)).week, week);
  const next = await h.leaderboard({ token: alice });
  assert.deepStrictEqual([next.week, next.current, next.entries.length, next.me.rank], [week + 1, true, 0, null]);
  const last = await h.leaderboard({ query: { week: String(week) } });
  assert.deepStrictEqual([last.current, last.entries[0].meters], [false, 350]);
  assert.strictEqual((await h.leaderboard({ query: { week: "999999" } })).week, week + 1, "future weeks show this week");
});

test("http: methods, bearer tokens and error codes", async () => {
  const { h } = setup();
  assert.deepStrictEqual(Object.keys(ROUTES).sort(), ["/api/leaderboard", "/api/pilot", "/api/run/finish", "/api/run/start"]);
  assert.strictEqual((await dispatch("pilotSet", { method: "GET" }, h)).status, 405);
  const made = await dispatch("pilotSet", { method: "POST", body: { name: "Alice" } }, h);
  assert.strictEqual(made.status, 200);
  const started = await dispatch("runStart", { method: "POST", body: {}, authorization: "Bearer " + made.body.token }, h);
  assert.match(started.body.runId, /^[0-9a-f]{32}$/);
  assert.strictEqual((await dispatch("runStart", { method: "POST", body: {} }, h)).status, 401);
});
