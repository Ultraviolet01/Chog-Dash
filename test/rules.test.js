const test = require("node:test");
const assert = require("node:assert");
const T = require("../js/rules.js");
const config = require("../js/config.js");

test("distance bound grows with time and allows every honest run", () => {
  const g = config.game;
  let prev = -1;
  for (const s of [1, 10, 30, 60, 300]) {
    const m = T.maxPossibleMeters(s);
    assert.ok(m > prev);
    assert.ok(m >= Math.floor(T.metersAtSeconds(s)), "an ideal run with no pickups must always be allowed");
    assert.ok(m >= (g.baseSpeed * s) / g.unitsPerMeter, "a genuine run at base speed must always be allowed");
    prev = m;
  }
});

test("zone lengths grow from 1 minute and zones loop", () => {
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6].map(k => T.zoneMinutes(k)), [1, 1.25, 1.75, 2.5, 3.5, 4.75, 6.25]);
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(k => T.zoneStartSeconds(k) / 60), [0, 1, 2.25, 4, 6.5, 10]);
  const at = m => { const z = T.zoneAt(m); return z.zone.id + "@" + z.loop; };
  const start = k => T.zoneStartMeters(k);
  assert.strictEqual(at(0), "outer@1");
  assert.strictEqual(at(start(1) - 1), "outer@1");
  assert.strictEqual(at(start(1)), "belt@1");
  assert.strictEqual(at(start(2) + 1), "drift@1");
  assert.strictEqual(at(start(3) + 1), "deep@1");
  assert.strictEqual(at(start(4) + 1), "milky@1");
  assert.strictEqual(at(start(5) + 1), "outer@2");
  assert.strictEqual(at(start(6) + 1), "belt@2");
  assert.strictEqual(T.zoneAt(start(2) + 120).intoZone, 120);
  assert.deepStrictEqual(config.game.zones.map(z => z.name), ["Outer Space", "Asteroid Belt", "Galactic Drift", "Deep Cosmic Zone", "Milky Way"]);
});

test("time-to-distance matches the game's speed curve", () => {
  const g = config.game;
  // Step the same rule the game uses and compare
  let units = 0, t = 0;
  while (t < 300) { units += T.speedAt(Math.floor(units / g.unitsPerMeter)) * 0.01; t += 0.01; }
  const sim = units / g.unitsPerMeter, formula = T.metersAtSeconds(300);
  assert.ok(Math.abs(sim - formula) / sim < 0.01, sim + " vs " + formula);
  assert.ok(Math.abs(T.metersAtSeconds(60) - T.zoneStartMeters(1)) < 1e-6);
});

test("distance bound allows a run that grabs every Dash", () => {
  const g = config.game, pk = g.pickups;
  // Simulate the fastest legal run: top speed rules plus a Dash every powerGapMin seconds from firstAt
  let units = 0, t = 0, dashLeft = 0, nextDash = pk.firstAt;
  while (t < 300) {
    if (t >= nextDash) { dashLeft += pk.dashSeconds; nextDash += pk.powerGapMin; }
    const base = T.speedAt(Math.floor(units / g.unitsPerMeter));
    units += base * (dashLeft > 0 ? pk.dashSpeedMult : 1) * 0.01;
    dashLeft = Math.max(0, dashLeft - 0.01);
    t += 0.01;
  }
  const meters = Math.floor(units / g.unitsPerMeter);
  assert.ok(meters <= T.maxPossibleMeters(300), meters + " > " + T.maxPossibleMeters(300));
});

test("speed keeps rising with distance, more slowly further on", () => {
  const g = config.game;
  const v = m => T.speedAt(m);
  assert.strictEqual(v(0), g.baseSpeed);
  const rampEnd = (g.rampSpeed - g.baseSpeed) / g.speedPerMeter;
  assert.ok(Math.abs(v(rampEnd) - g.rampSpeed) < 1e-9, "ramp joins the slow climb smoothly");
  let prev = 0;
  for (const m of [100, 1000, rampEnd + 1, 5000, 50000, 200000, 1000000]) { assert.ok(v(m) > prev, "rises at " + m); prev = v(m); }
  // The climb slows down: each extra 10 km adds less speed than the one before
  assert.ok(v(20000) - v(10000) > v(30000) - v(20000));
  // Zone 5 is much faster than the early ramp's top
  assert.ok(v(T.zoneStartMeters(4)) > g.rampSpeed * 1.15);
});

test("weeks run Monday to Monday, 00:00 UTC", () => {
  const w = T.weekOf(Date.UTC(2026, 9, 14, 12));
  assert.strictEqual(T.weekStartsAt(w), Date.UTC(2026, 9, 12));
  assert.strictEqual(T.weekOf(Date.UTC(2026, 9, 18, 23, 59, 59)), w);
  assert.strictEqual(T.weekOf(Date.UTC(2026, 9, 19)), w + 1);
});
