/*
 * Game rules: weeks, the speed curve, zones and the furthest distance possible in a given time.
 * Pure functions shared by the browser (window.DashRules) and the server.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./config.js"));
  else root.DashRules = factory(root.DashConfig);
})(typeof self !== "undefined" ? self : this, function (config) {
  // Weeks start on Monday 00:00 UTC (1970-01-01 was a Thursday): the same weeks for the leaderboard and quests.
  const weekOf = t => Math.floor((Math.floor(t / 864e5) + 3) / 7);
  const weekStartsAt = w => (w * 7 - 3) * 864e5;

  // World speed (units/s) at a distance (m): a quick ramp, then a slower climb that never stops.
  function speedAt(meters, cfg) {
    const g = (cfg || config).game, m = Math.max(0, meters);
    const rampEnd = (g.rampSpeed - g.baseSpeed) / g.speedPerMeter;
    if (m <= rampEnd) return g.baseSpeed + m * g.speedPerMeter;
    return g.rampSpeed + g.lateGrowth * Math.sqrt(m - rampEnd);
  }

  // Upper bound on distance (meters) reachable in `seconds`: the speed curve plus every Dash a run could
  // get (one power-up per powerGapMin seconds from firstAt, each worth dashSeconds), plus 2% for frame timing.
  function maxPossibleMeters(seconds, cfg) {
    const g = (cfg || config).game, pk = g.pickups;
    const dt = 0.02;
    let units = 0, dashLeft = 0, nextDash = pk ? pk.firstAt : Infinity;
    for (let t = 0; t < seconds; t += dt) {
      if (pk && t >= nextDash) { dashLeft += pk.dashSeconds; nextDash += pk.powerGapMin; }
      const speed = speedAt(units / g.unitsPerMeter, cfg) * (dashLeft > 0 ? pk.dashSpeedMult : 1);
      units += speed * dt;
      dashLeft = Math.max(0, dashLeft - dt);
    }
    return Math.floor((units * 1.02) / g.unitsPerMeter);
  }

  // Distance (m) an ideal run has covered after `seconds` (no pickups). Built once as a table of
  // whole seconds, extended on demand, and interpolated.
  const distTable = { cfg: null, meters: [0], units: 0, t: 0 };
  function metersAtSeconds(seconds, cfg) {
    const c = cfg || config, g = c.game;
    if (distTable.cfg !== c) { distTable.cfg = c; distTable.meters = [0]; distTable.units = 0; distTable.t = 0; }
    const need = Math.ceil(Math.max(0, seconds)) + 1;
    const dt = 0.02, perSecond = Math.round(1 / dt);
    while (distTable.meters.length <= need) {
      for (let i = 0; i < perSecond; i++) distTable.units += speedAt(distTable.units / g.unitsPerMeter, c) * dt;
      distTable.meters.push(distTable.units / g.unitsPerMeter);
    }
    const s = Math.max(0, seconds), k = Math.floor(s), f = s - k;
    return distTable.meters[k] + (distTable.meters[k + 1] - distTable.meters[k]) * f;
  }

  // Length in minutes of the k-th zone of a run (k = 0, 1, 2 ...): 1, 1.25, 1.75, 2.5, 3.5, 4.75 ...
  function zoneMinutes(k, cfg) {
    const g = (cfg || config).game;
    return g.zoneFirstMinutes + g.zoneGrowthMinutes * (k * (k + 1)) / 2;
  }
  function zoneStartSeconds(k, cfg) {
    let s = 0;
    for (let j = 0; j < k; j++) s += zoneMinutes(j, cfg) * 60;
    return s;
  }
  function zoneStartMeters(k, cfg) { return metersAtSeconds(zoneStartSeconds(k, cfg), cfg); }

  // Which zone a distance falls in. Zones repeat in order; loop counts from 1.
  function zoneAt(meters, cfg) {
    const zones = (cfg || config).game.zones;
    const m = Math.max(0, meters);
    let k = 0;
    while (zoneStartMeters(k + 1, cfg) <= m) k++;
    const start = zoneStartMeters(k, cfg);
    return { index: k % zones.length, zone: zones[k % zones.length], loop: Math.floor(k / zones.length) + 1,
      number: k + 1, intoZone: m - start, startMeters: start, endMeters: zoneStartMeters(k + 1, cfg) };
  }

  return { weekOf, weekStartsAt, speedAt, maxPossibleMeters, metersAtSeconds, zoneMinutes, zoneStartSeconds, zoneStartMeters, zoneAt };
});
