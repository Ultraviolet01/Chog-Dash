/*
 * The player's quest progress, kept on this device (localStorage): quests, badges, the streak, streak lives and the
 * badge pinned to the run card. The rules are in js/quests.js. A copy is saved on the server (js/ui.js) so a backup code
 * can bring it back.
 */
(function (root) {
  const Q = root.DashQuests;
  const KEY = "chogDashQuests";

  function load() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    return s && typeof s === "object" ? s : { quest: null, badges: null, streak: null, log: null, lives: 0, pin: null };
  }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }

  // The Quests screen: today's quests, the streak, badges
  function view() { return Q.questView(load(), Date.now()); }
  // A finished run: spends the streak lives it used, then applies quests. Returns what it earned.
  function finish(result) {
    const s = load();
    s.lives = Math.max(0, (s.lives || 0) - (result.bankLivesUsed || 0));
    const out = Q.progressRun(s, Q.runStats(result), Date.now());
    save(Object.assign(out.rec, { pin: s.pin, at: Date.now() }));
    return out.result;
  }
  function lives() { return load().lives || 0; }
  // Pins one of your badges to the run card; null unpins
  function setPin(id) {
    const s = load();
    if (id != null && Q.tierIndex(id, s.badges && s.badges[id]) < 0) throw new Error("You haven't earned that badge yet");
    s.pin = id;
    s.at = Date.now();
    save(s);
    return s.pin;
  }

  // Combines this browser's record with a saved copy: the newer one, with the best of both for badges and the streak.
  // A streak's lives are counted in its own record, so they stay with the newer one.
  function merge(other) {
    const mine = load();
    if (!other || typeof other !== "object") return;
    const [a, b] = (other.at || 0) > (mine.at || 0) ? [other, mine] : [mine, other];
    const badges = Object.assign({}, b.badges);
    Object.keys(a.badges || {}).forEach(id => {
      const x = a.badges[id], y = badges[id];
      badges[id] = !y || (x.count || 0) + (x.best || 0) >= (y.count || 0) + (y.best || 0) ? x : y;
    });
    const day = r => (r.streak && r.streak.lastDay) || 0, n = r => (r.streak && r.streak.count) || 0;
    const streak = day(b) > day(a) || (day(b) === day(a) && n(b) > n(a)) ? b.streak : a.streak;
    save(Object.assign({}, a, { badges, streak: streak || null }));
  }
  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }

  root.DashProgress = { load, merge, clear, view, finish, lives, setPin };
})(window);
