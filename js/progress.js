/*
 * The player's quest progress, kept on this device (localStorage): quests, badges, the streak, streak lives and the
 * badge pinned to the run card. The rules are in js/quests.js.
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
    save(Object.assign(out.rec, { pin: s.pin }));
    return out.result;
  }
  function lives() { return load().lives || 0; }
  // Pins one of your badges to the run card; null unpins
  function setPin(id) {
    const s = load();
    if (id != null && Q.tierIndex(id, s.badges && s.badges[id]) < 0) throw new Error("You haven't earned that badge yet");
    s.pin = id;
    save(s);
    return s.pin;
  }

  root.DashProgress = { view, finish, lives, setPin };
})(window);
