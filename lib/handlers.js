/*
 * Leaderboard API logic, independent of the HTTP framework so it can be tested directly.
 *
 * Trust model:
 * - A pilot is a name claimed from one device. The server gives that device a signed token; the token is the only
 *   proof of who a pilot is (no account, email or password).
 * - Scores are checked for plausibility against server time and the game's speed limits. This stops casual cheating,
 *   not a determined attacker who fakes plausible runs. See docs/LEADERBOARD.md.
 */
const crypto = require("crypto");
const config = require("../js/config.js");
const Rules = require("../js/rules.js");

const RUN_TTL = 6 * 3600;           // seconds: an unfinished run session expires after 6 hours
const CLOCK_SLACK_MS = 3000;        // allowed difference between client and server run time
const DISTANCE_SLACK_M = 5;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Pilot names: 3-16 letters, numbers or underscores, starting with a letter
const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{2,15}$/;

function createHandlers({ store, secret, now = () => Date.now() }) {
  if (!secret) throw new Error("SESSION_SECRET is required");

  const macOf = body => crypto.createHmac("sha256", secret).update(body).digest("base64url");
  function sign(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return body + "." + macOf(body);
  }
  // Returns the pilot's ID
  function verifyToken(token) {
    if (!token || typeof token !== "string" || !token.includes(".")) throw new HttpError(401, "Pick a pilot name first");
    const [body, mac] = token.split(".");
    const a = Buffer.from(mac || ""), b = Buffer.from(macOf(body));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, "Pilot not recognised, pick a pilot name again");
    const { p } = JSON.parse(Buffer.from(body, "base64url").toString());
    if (typeof p !== "string") throw new HttpError(401, "Pilot not recognised, pick a pilot name again");
    return p;
  }

  async function getRun(pilot, runId) {
    if (typeof runId !== "string" || !/^[0-9a-f]{32}$/.test(runId)) throw new HttpError(400, "Invalid run");
    const s = await store.get("run:" + runId);
    if (!s) throw new HttpError(404, "Run session not found or expired");
    if (s.pilot !== pilot) throw new HttpError(403, "This run belongs to another pilot");
    return s;
  }

  return {
    // POST { name } -> { token, name }. Without a token: claims the name for a new pilot. With one: renames that pilot.
    // Names are unique regardless of letter case. Changing a name frees the old one.
    async pilotSet({ body, token }) {
      const pilot = token ? verifyToken(token) : crypto.randomBytes(16).toString("hex");
      const name = body && typeof body.name === "string" ? body.name.trim() : "";
      if (!NAME_RE.test(name)) throw new HttpError(400, "Pilot names are 3 to 16 letters, numbers or underscores, starting with a letter");
      const key = "name:" + name.toLowerCase();
      if (!(await store.setNX(key, pilot)) && await store.get(key) !== pilot) throw new HttpError(409, "That pilot name is taken");
      const current = await store.get("pilot:" + pilot);
      await store.set("pilot:" + pilot, name);
      if (current && current.toLowerCase() !== name.toLowerCase()) await store.del("name:" + current.toLowerCase());
      return { token: sign({ p: pilot }), name };
    },

    // POST {} (pilot) -> { runId }: a run session, asked for when the ready screen shows
    async runStart({ token }) {
      const pilot = verifyToken(token);
      if (!(await store.get("pilot:" + pilot))) throw new HttpError(401, "Pilot not recognised, pick a pilot name again");
      const runId = crypto.randomBytes(16).toString("hex");
      await store.set("run:" + runId, { runId, pilot, startedAt: now() }, RUN_TTL);
      return { runId };
    },

    // POST { runId, meters, durationMs } (pilot) -> { status, meters, rank, week } or { status: "rejected", reason }
    async runFinish({ body, token }) {
      const pilot = verifyToken(token);
      const { runId, meters, durationMs } = body || {};
      const s = await getRun(pilot, runId);
      if (!(await store.setNX("done:" + runId, 1, RUN_TTL))) throw new HttpError(409, "This run was already submitted");
      const record = {
        runId, pilot, week: null,
        meters: Number.isInteger(meters) ? meters : null,
        durationMs: Number.isInteger(durationMs) ? durationMs : null,
        status: "rejected", reason: null, submittedAt: now(),
      };
      const reject = async reason => {
        record.reason = reason;
        await store.pushRun(record);
        return { status: "rejected", reason };
      };

      if (!Number.isInteger(meters) || meters < 0) return reject("Invalid distance");
      if (!Number.isInteger(durationMs) || durationMs <= 0) return reject("Invalid run time");
      if (durationMs > now() - s.startedAt + CLOCK_SLACK_MS) return reject("Run time is longer than the session existed");
      if (meters > Rules.maxPossibleMeters(durationMs / 1000) + DISTANCE_SLACK_M) return reject("Distance is not possible in that run time");

      const week = Rules.weekOf(now() - durationMs);   // the week the run took off in
      Object.assign(record, { status: "validated", week });
      await store.pushRun(record);
      const board = store.week(week);
      await board.updateBest(pilot, meters, record);   // one entry per pilot per week
      return { status: "validated", meters, rank: await board.rank(pilot), week };
    },

    // GET ?week= -> { week, current, startsAt, endsAt, entries: [{ rank, name, meters, mine }], me }: a week's
    // leaderboard (this week by default). With a pilot token, `me` is the pilot's own standing that week:
    // { rank, name, meters }, or { rank: null, name } if they have no run on it.
    async leaderboard({ token, query } = {}) {
      const cur = Rules.weekOf(now());
      const w = query && /^\d{1,6}$/.test(String(query.week)) ? Math.min(Number(query.week), cur) : cur;
      const board = store.week(w);
      let pilot = null;
      if (token) try { pilot = verifyToken(token); } catch (e) { /* the board is public anyway */ }
      const top = await board.top(config.leaderboard.size);
      const names = top.length ? await store.mget(top.map(r => "pilot:" + r.pilot)) : [];
      let me = null;
      if (pilot) {
        const name = await store.get("pilot:" + pilot);
        const best = await board.best(pilot);
        if (name) me = best ? { rank: await board.rank(pilot), name, meters: best.meters } : { rank: null, name };
      }
      return {
        week: w, current: w === cur, startsAt: Rules.weekStartsAt(w), endsAt: Rules.weekStartsAt(w + 1),
        entries: top.map((r, i) => ({ rank: i + 1, name: names[i] || "Unknown pilot", meters: r.meters, mine: r.pilot === pilot })),
        me,
      };
    },
  };
}

module.exports = { createHandlers, HttpError };
