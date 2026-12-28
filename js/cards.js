/*
 * Boost cards: every so often in a run the world stops and the player picks 1 of 3 small boosts.
 *
 * - Picks are earned with XP (metres flown, near misses, Stardust); each one needs 70% more XP than the last.
 * - Each pick has one free reroll, which deals 3 different cards. With nothing picked in 10 seconds the run goes on.
 * - Cards stack: the same card can be picked again, up to its max. Some are "once" cards and leave the deck when taken.
 * - Rarer cards are stronger and turn up less.
 * - No card makes the rocket faster, so distances stay comparable (and within what the server allows).
 *
 * The game (js/game.js) calls offer() when a pick is due and applies the chosen card through the ctx it passes in:
 *   ctx = { pickups, taken, addShield(n), setMod(key, value), getMod(key), later(fn): run fn when the run goes on }
 */
(function (root) {
  const RARITY = { common: { w: 60, color: "#6ee7a8", label: "COMMON" }, rare: { w: 30, color: "#4fb4ff", label: "RARE" }, epic: { w: 10, color: "#ffb84d", label: "EPIC" } };

  // icon: a small SVG path drawn at 48x48 in the card's colour
  const ICONS = {
    shield: '<path d="M24 5l15 6v11c0 10-7 17-15 21C16 39 9 32 9 22V11z"/>',
    heart: '<path d="M24 41S7 30 7 18a9 9 0 0 1 17-4 9 9 0 0 1 17 4c0 12-17 23-17 23z"/>',
    clock: '<circle cx="24" cy="26" r="16" fill="none" stroke-width="5"/><path d="M22 16h4v11l7 5-2 3-9-6z"/>',
    magnet: '<path d="M9 8h10v16a5 5 0 0 0 10 0V8h10v16a15 15 0 0 1-30 0z"/>',
    star: '<path d="M24 4l6 13 14 2-10 10 2 14-12-7-12 7 2-14L4 19l14-2z"/>',
    eye: '<path d="M4 24s8-13 20-13 20 13 20 13-8 13-20 13S4 24 4 24z"/><circle cx="24" cy="24" r="6" fill="#0b0f1c"/>',
    bubble: '<circle cx="24" cy="24" r="17" fill="none" stroke-width="5"/><circle cx="18" cy="18" r="4"/>',
    horn: '<path d="M5 20h8l20-12v32L13 28H5z"/><path d="M37 16a10 10 0 0 1 0 16" fill="none" stroke-width="4"/><path d="M14 29l3 11h6l-3-11z"/>',
    wheel: '<circle cx="24" cy="24" r="17" fill="none" stroke-width="5"/><path d="M22 7h4v34h-4zM7 22h34v4H7z"/>',
    snow: '<path d="M22 4h4v40h-4zM4 22h40v4H4zM10 7l31 31-3 3L7 10zM38 7l3 3-31 31-3-3z"/>',
  };

  // Each card: id, name, text, rarity, icon, apply(ctx). once: leaves the deck once taken; max: how many times it can be taken.
  const CARDS = [
    { id: "shield", name: "Energy Shield", text: "Absorbs the next hit. Stacks.", rarity: "rare", icon: "shield", w: 0.7, apply: c => c.addShield(1) },
    { id: "life", name: "Spare Life", text: "+1 extra life right now.", rarity: "rare", icon: "heart", w: 0.4, max: 1, apply: c => c.pickups.giveLife() },
    { id: "overcharge", name: "Overcharge", text: "Power-ups last 30% longer.", rarity: "common", icon: "clock", max: 3, apply: c => c.pickups.mod({ powerTime: 0.3 }) },
    { id: "magnet", name: "Magnetic Hull", text: "Stardust near you flies in by itself.", rarity: "common", icon: "magnet", max: 3, apply: c => c.pickups.mod({ pull: 3 }) },
    { id: "rush", name: "Stardust Rush", text: "Stardust counts double for 20 s.", rarity: "common", icon: "star", apply: c => c.pickups.mod({ dustDouble: 20 }) },
    { id: "ace", name: "Daredevil", text: "Near misses count from 25% further away.", rarity: "rare", icon: "eye", max: 2, apply: c => c.setMod("nearMargin", c.getMod("nearMargin") + 0.35) },
    { id: "lucky", name: "Lucky Bubbles", text: "Power-ups turn up 35% more often.", rarity: "common", icon: "bubble", max: 2, apply: c => c.pickups.mod({ powerGap: 0.35 }) },
    { id: "horn", name: "Horn Call", text: "A Golden Horn appears in a few seconds.", rarity: "rare", icon: "horn", apply: c => c.pickups.mod({ hornSoon: true }) },
    { id: "steady", name: "Steady Hands", text: "Steer 15% faster.", rarity: "common", icon: "wheel", max: 2, apply: c => c.setMod("steer", c.getMod("steer") * 1.15) },
    { id: "freeze", name: "Cryo Field", text: "Slow-Mo for a few seconds when the run goes on.", rarity: "epic", icon: "snow", apply: c => c.later(() => c.pickups.activate("slow")) },
    { id: "guardian", name: "Guardian Angel", text: "2 shields and 1 extra life.", rarity: "epic", icon: "shield", once: true, w: 0.35, apply: c => { c.addShield(2); c.pickups.giveLife(); } },
  ];

  // Each card's own glow colour
  const GLOW = { shield: "#4fb4ff", life: "#ff5a7a", overcharge: "#ffb84d", magnet: "#4fd1ff", rush: "#ffd45a", ace: "#5cf0c0",
    lucky: "#7dff9a", horn: "#ffcf4d", steady: "#9a8cff", freeze: "#8ae8ff", guardian: "#e08cff" };
  // Pick n needs XP_FIRST x XP_GROWTH^n more XP than the one before: 400, 680, 1156, 1965 ...
  const XP_FIRST = 400, XP_GROWTH = 1.7;
  const xpNeed = n => Math.round(XP_FIRST * Math.pow(XP_GROWTH, n));
  const nextAt = n => { let t = 0; for (let i = 0; i <= n; i++) t += xpNeed(i); return t; };   // total XP where pick n comes

  // Draws 3 different cards the player can still take, weighted by rarity
  function draw(taken, avoid) {
    const pool = CARDS.filter(c => !(c.once && taken[c.id]) && !(c.max && (taken[c.id] || 0) >= c.max));
    const out = [];
    let tries = 0;
    while (out.length < 3 && tries++ < 200) {
      const fresh = pool.filter(c => !out.includes(c) && !(avoid || []).includes(c.id));
      const list = fresh.length ? fresh : pool.filter(c => !out.includes(c));
      if (!list.length) break;
      const wt = c => RARITY[c.rarity].w * (c.w || 1);   // c.w: a card's own weight on top of its rarity (life cards are rarer)
      const total = list.reduce((s, c) => s + wt(c), 0);
      let r = Math.random() * total;
      for (const c of list) { r -= wt(c); if (r <= 0) { out.push(c); break; } }
    }
    return out;
  }

  // ---------- The pick screen ----------
  const $ = id => document.getElementById(id);
  const PICK_SECS = 10;
  let open = null, timerId = 0;   // open: { hand, done, rerolled, ctx, left }
  function cardHtml(c, i) {
    const r = RARITY[c.rarity], col = GLOW[c.id] || r.color;   // each card glows in its own colour; the rarity label keeps the rarity colour
    return '<button class="bc-card r-' + c.rarity + '" data-pick="' + i + '" style="--rc:' + col + ';--rar:' + r.color + '">' +
      '<span class="bc-rar">' + r.label + "</span>" +
      '<svg class="bc-ico" viewBox="0 0 48 48" aria-hidden="true" fill="' + col + '" stroke="' + col + '">' + ICONS[c.icon] + "</svg>" +
      "<b>" + c.name + "</b><span class=\"bc-text\">" + c.text + "</span>" +
      '<kbd>' + (i + 1) + "</kbd></button>";
  }
  function render() {
    $("bcHand").innerHTML = open.hand.map(cardHtml).join("");
    $("bcReroll").disabled = open.rerolled;
    $("bcReroll").textContent = open.rerolled ? "Reroll used" : "Reroll";
    drawTimer();
  }
  function drawTimer() {
    $("bcTFill").style.transform = "scaleX(" + Math.max(0, open.left / PICK_SECS) + ")";
    $("bcTNum").textContent = Math.ceil(Math.max(0, open.left));
    $("bcTimer").classList.toggle("low", open.left <= 3);
  }
  // Nothing picked in time: the run goes on without a card. The clock waits while the player is in another tab or window.
  function startTimer() {
    clearInterval(timerId);
    let last = performance.now();
    timerId = setInterval(() => {
      const now = performance.now(), dt = (now - last) / 1000; last = now;
      if (document.hidden || !document.hasFocus()) return;
      open.left -= Math.min(dt, 0.5);
      if (open.left <= 0) finish(null); else drawTimer();
    }, 100);
  }
  function close() {
    clearInterval(timerId);
    open = null;
    $("boostCards").classList.remove("show");
    document.body.classList.remove("picking");
  }
  // Shows the pick screen. done(card) is called once a card is chosen, or done(null) without one.
  function offer(ctx, done) {
    open = { hand: draw(ctx.taken), done, rerolled: false, ctx, left: PICK_SECS };
    render();
    startTimer();
    $("boostCards").classList.add("show");
    document.body.classList.add("picking");
  }
  function finish(card) {
    const o = open;
    close();
    if (card) o.ctx.taken[card.id] = (o.ctx.taken[card.id] || 0) + 1;
    o.done(card);
  }
  function choose(i) { if (open && open.hand[i]) finish(open.hand[i]); }
  function skip() { if (open) finish(null); }
  function reroll() {
    if (!open || open.rerolled) return;
    open.rerolled = true;
    open.hand = draw(open.ctx.taken, open.hand.map(c => c.id));
    if (root.DashAudio) root.DashAudio.play("mystery");
    render();
  }

  const box = $("boostCards");
  box.addEventListener("click", e => {
    e.stopPropagation();
    const b = e.target.closest("[data-pick]");
    if (b) choose(+b.dataset.pick);
    else if (e.target.closest("#bcReroll")) reroll();
    else if (e.target.closest("#bcSkip")) skip();
  });
  window.addEventListener("keydown", e => {
    if (!open) return;
    const pick = /^(?:Digit|Numpad)([123])$/.exec(e.code);
    if (!pick && !["KeyX", "KeyR", "Space", "Enter", "Escape", "KeyP"].includes(e.code)) return;   // steering keys go to the game
    if ((e.code === "Enter" || e.code === "Space") && box.contains(document.activeElement)) return;   // presses the focused button
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;
    if (pick) choose(pick[1] - 1);
    else if (e.code === "KeyX") skip();
    else if (e.code === "KeyR") reroll();
  }, true);

  root.DashCards = { CARDS, nextAt, offer, close, draw };
})(window);
