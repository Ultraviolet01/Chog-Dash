/*
 * Menus and flow: the home screen, runs, quests, pilot names, score submission and the leaderboard view.
 */
(function (root) {
  const cfg = root.DashConfig, T = root.DashRules, Art = root.DashArt, Progress = root.DashProgress;
  const $ = id => document.getElementById(id);
  const BEST = "chogDashPracticeBest";   // (the key's old name, so bests already set on a device are kept)
  const PILOT = "chogDashPilot", GUEST = "chogDashGuest";
  // Touch screen: a coarse pointer, or touch support without a mouse/trackpad as the main pointer (some phones and
  // in-app browsers don't report a coarse pointer).
  const isTouch = !!window.matchMedia && (matchMedia("(pointer: coarse)").matches ||
    (("ontouchstart" in window || (navigator.maxTouchPoints || 0) > 0) && !matchMedia("(pointer: fine)").matches));

  let game;
  const S = {
    pilot: null,            // { token, name, code, codeSaved }: this browser's pilot, made on its first run. No login: it's just remembered
    runId: null, activeRunId: null, activeWait: null, sessionWait: null, startedReq: -1, runStatus: { text: "", kind: "" }, sessionReq: 0, runCounter: 0,
    lastRun: null,          // the finished run, for the run card
  };

  // ---------- Helpers ----------
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function show(panelId) {
    ["menuPanel", "pilotPanel", "lbPanel", "howPanel", "questPanel"].forEach(id => $(id).classList.toggle("show", id === panelId));
    if (panelId !== "questPanel") clearInterval(questTimer);
    if (panelId === "menuPanel") { refreshHome(); $("questStrip").classList.remove("show"); stopReveal(); }
  }
  function setStatus(el, text, kind) { el.textContent = text; el.className = "status" + (kind ? " " + kind : ""); }
  function readNum(key) { try { return Number(localStorage.getItem(key)) || 0; } catch (e) { return 0; } }
  function writeNum(key, v) { try { localStorage.setItem(key, String(v)); } catch (e) {} }
  // lines: strings, or [text, "warn" | "good"]
  function setMsg(title, lines) {
    const body = lines.filter(Boolean).map(l => {
      const [text, kind] = Array.isArray(l) ? l : [l, ""];
      return '<span class="sub' + (kind ? " " + kind : "") + '">' + esc(text) + "</span>";
    }).join("");
    $("msg").innerHTML = esc(title) + body;
    $("msg").style.display = "block";
  }
  const controlsText = () => (isTouch
    ? "Drag to fly the rocket up, down, left and right."
    : "Move the mouse to fly the rocket. Or use the keyboard: W/A/S/D or the arrow keys. The rocket stays put when you let go. F for full screen. P to pause.");
  const startText = () => (isTouch ? "Tap to start" : "Press Space or click to start");
  const portraitTip = () => (window.innerHeight > window.innerWidth ? "Tip: turn your phone sideways for a bigger view." : "");

  async function apiCall(path, body, token) {
    const opts = { method: body ? "POST" : "GET", headers: {} };
    if (body) { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body); }
    if (token) opts.headers.authorization = "Bearer " + token;
    let res;
    if (location.protocol === "file:") {   // no server when the page is opened as a file
      const err = new Error("Leaderboard server not reachable"); err.offline = true; throw err;
    }
    try { res = await fetch(cfg.leaderboard.apiBase + path, opts); }
    catch (e) { const err = new Error("Leaderboard server not reachable"); err.offline = true; throw err; }
    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error((data && data.error) || "Leaderboard server error " + res.status);
      err.status = res.status;
      if (res.status === 404 && !data) err.offline = true;
      throw err;
    }
    return data;
  }

  // ---------- Start ----------
  function start() {
    loadPilot();
    syncSave();
    $("goFace").src = Art.rookieCanvas().toDataURL();
    game = root.DashGame.init({ onReady, onStart, onEnd, onRetry: playAgain });
    $("playBtn").onclick = play;
    $("pilotChip").onclick = openPilot;
    $("lbBtn").onclick = () => openLeaderboard();
    $("howBtn").onclick = openHow;
    $("pilotBack").onclick = () => show("menuPanel");
    $("lbBack").onclick = () => show("menuPanel");
    $("lbPrev").onclick = () => openLeaderboard(lbWeek - 1);
    $("lbRefresh").onclick = () => openLeaderboard(lbWeek);
    $("lbNext").onclick = () => openLeaderboard(lbWeek + 1);
    $("howBack").onclick = () => show("menuPanel");
    $("questBtn").onclick = openQuests;
    $("questBack").onclick = () => show("menuPanel");
    $("questRefresh").onclick = openQuests;
    setupFullscreen();
    setupSound();
    placeHero();
    window.addEventListener("resize", () => setTimeout(placeHero, 50));
    // Space or Enter on the home screen plays
    window.addEventListener("keydown", e => {
      if (!$("menuPanel").classList.contains("show") || e.repeat) return;
      if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); play(); }
    });
    refreshHome();
    $("hudMenuBtn").onclick = backToMenu;
    $("pilotSave").onclick = savePilot;
    $("codeCopy").onclick = copyCode;
    $("codeFile").onclick = downloadCode;
    $("codeNew").onclick = replaceCode;
    $("restoreBtn").onclick = restorePilot;
    $("restoreInput").addEventListener("keydown", e => { if (e.key === "Enter") restorePilot(); });
    $("pilotInput").addEventListener("keydown", e => { if (e.key === "Enter") savePilot(); });
    $("cardBtn").onclick = openCard;
    $("againBtn").onclick = playAgain;
    $("endHomeBtn").onclick = backToMenu;
    $("endLbBtn").onclick = () => { backToMenu(); openLeaderboard(); };
    window.addEventListener("keydown", e => {
      if (e.code === "KeyR" && !e.repeat && game.state === "dead" && !document.querySelector(".panel.show") && e.target.tagName !== "INPUT") playAgain();
    });
    // On click (not pointer down), so the tap ends on this screen and can't land on the game over card's buttons below
    $("hsScreen").addEventListener("click", hsContinue);
    window.addEventListener("keydown", e => {
      if (!$("hsScreen").classList.contains("show") || e.repeat) return;
      if (["Space", "Enter", "Escape", "NumpadEnter"].includes(e.code)) { e.preventDefault(); hsContinue(); }
    });
    $("cardClose").onclick = closeCard;
    $("cardSave").onclick = saveCard;
    $("cardShare").onclick = shareCard;
    $("cardX").onclick = shareToX;
    $("cardFmtWide").onclick = () => setCardFormat("wide");
    $("cardFmtSquare").onclick = () => setCardFormat("square");
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      if ($("cardPanel").classList.contains("show")) closeCard();
      else if (game.state === "dead" && !document.querySelector(".panel.show")) backToMenu();
    });
  }

  // ---------- How to play: six swipeable pages ----------
  let howPage = 0, howBuilt = false;
  const HOW_PAGES = 6;
  function openHow() {
    if (!howBuilt) { buildHow(); howBuilt = true; }
    goHow(0, true);
    show("howPanel");
  }
  function goHow(i, instant) {
    howPage = Math.max(0, Math.min(HOW_PAGES - 1, i));
    const track = $("howTrack");
    track.style.transition = instant ? "none" : "";
    track.style.transform = "translateX(" + (-howPage * 100) + "%)";
    $("howStep").textContent = (howPage + 1) + " / " + HOW_PAGES;
    [...$("howDots").children].forEach((d, k) => { d.classList.toggle("on", k === howPage); d.setAttribute("aria-selected", k === howPage); });
    $("howPrev").style.visibility = howPage ? "visible" : "hidden";
    const last = howPage === HOW_PAGES - 1;
    $("howNext").textContent = last ? "PLAY" : "Next";
    $("howNext").classList.toggle("how-play", last);
    [...track.children].forEach((pg, k) => pg.setAttribute("aria-hidden", k !== howPage));
  }
  const canvasImg = (c, cls) => '<img class="' + cls + '" alt="" src="' + c.toDataURL() + '">';
  function keycap(k, wide) { return '<span class="keycap' + (wide ? " wide" : "") + '">' + k + "</span>"; }
  function buildHow() {
    // Page 1: the player's own controls (touch or keyboard and mouse)
    const mouseSvg = '<svg class="how-mouse" viewBox="0 0 40 60" aria-hidden="true"><rect x="3" y="3" width="34" height="54" rx="17"/><path d="M20 3v18M3 21h34"/><rect x="17" y="10" width="6" height="8" rx="3" class="wheel"/></svg>';
    const fingerSvg = '<svg class="how-finger" viewBox="0 0 120 120" aria-hidden="true"><path class="trail" d="M30 90 C 50 70, 70 80, 92 40"/><path class="arrow" d="M84 36 L94 38 L92 48"/><circle class="touch" cx="30" cy="90" r="14"/><circle class="touch-dot" cx="30" cy="90" r="5"/></svg>';
    if (isTouch) {
      $("howControls").innerHTML = '<div class="ctl-touch">' + fingerSvg + "</div>";
      $("howControlsText").innerHTML = "<li><b>Drag anywhere</b> to fly up, down, left and right. Your finger never covers the rocket.</li>" +
        "<li><b>Tap</b> to start a run.</li><li><b>Pause</b> with the button top left. Resume counts down 3, 2, 1 so you can get ready.</li><li>Turn your phone sideways for a bigger view.</li>";
    } else {
      $("howControls").innerHTML = '<div class="ctl-row"><div class="ctl-keys"><div>' + keycap("W") + '</div><div>' + keycap("A") + keycap("S") + keycap("D") +
        '</div></div><span class="ctl-or">or</span><div class="ctl-keys"><div>' + keycap("&uarr;") + '</div><div>' + keycap("&larr;") + keycap("&darr;") + keycap("&rarr;") +
        '</div></div><span class="ctl-or">or</span>' + mouseSvg + "</div>";
      $("howControlsText").innerHTML = "<li><b>Mouse:</b> the rocket follows it. <b>Keys:</b> it stays where you leave it.</li>" +
        "<li>" + keycap("Space", true) + " or click to start. " + keycap("R") + " to play again after a crash.</li>" +
        "<li>" + keycap("F") + " full screen.</li>" +
        "<li>" + keycap("P") + " or " + keycap("Esc") + " pauses. Resume counts down 3, 2, 1 so you can get ready.</li>";
    }
    // Page 3: the real in-game pickup icons
    const I = root.DashPickups.icons, P = cfg.game.pickups, TYPES = root.DashPickups.TYPES;
    const bubble = type => { const c = document.createElement("canvas"); c.width = c.height = 128; const g = c.getContext("2d");
      g.drawImage(I.bubbleCanvas(false, TYPES[type].color), 0, 0, 128, 128); g.drawImage(I.iconCanvas(type, false), 12, 12, 104, 104); g.drawImage(I.bubbleCanvas(true), 0, 0, 128, 128); return c; };
    const items = [
      [canvasImg(I.stardustCanvas(), "pk-ic"), "Stardust", "Every " + P.stardustPerLife + " = an extra life (max " + P.maxLives + ")."],
      [canvasImg(I.hornCanvas(), "pk-ic"), "Golden Horn", "Rare. Worth " + P.hornStardust + " Stardust."],
      [canvasImg(bubble("dash"), "pk-ic"), TYPES.dash.name, "x" + P.dashSpeedMult + " speed and smash through anything for " + P.dashSeconds + " s."],
      [canvasImg(bubble("magnet"), "pk-ic"), TYPES.magnet.name, "Pulls in Stardust and Horns for " + P.magnetSeconds + " s."],
      [canvasImg(bubble("slow"), "pk-ic"), TYPES.slow.name, "Slows everything down for " + P.slowSeconds + " s."],
      [canvasImg(bubble("nova"), "pk-ic"), TYPES.nova.name, "Clears every small obstacle on screen."],
      [canvasImg(bubble("radar"), "pk-ic"), TYPES.radar.name, "Outlines obstacles for " + P.radarSeconds + " s. Deep Cosmic Zone only."],
      [canvasImg(bubble("mystery"), "pk-ic"), TYPES.mystery.name, "A random power-up."],
    ];
    $("howPickups").innerHTML = items.map(([ic, n, d]) => '<div class="pk">' + ic + '<div><div class="pk-n">' + esc(n) + '</div><div class="pk-d">' + esc(d) + "</div></div></div>").join("");
    // Page 4: the zones as a path, with their real lengths
    const ZC = { outer: "#7a8cff", belt: "#d8a46a", drift: "#3ad0ff", deep: "#b04cff", milky: "#ffd27a" };
    const ZD = { outer: "Open space. A balanced mix to warm up.", belt: "A packed asteroid field, with big rocks.", drift: "Debris that drifts hard sideways.",
      deep: "Darker, and you see less far ahead.", milky: "The finale: everything moves." };
    $("howZones").innerHTML = cfg.game.zones.map((z, k) => '<div class="zn" style="--zc:' + ZC[z.id] + '"><div class="zn-dot">' + (k + 1) + '</div><div class="zn-body"><div class="zn-n">' +
      esc(z.name) + ' <span class="zn-t">' + fmtClock(T.zoneMinutes(k) * 60000) + ' min</span></div><div class="zn-d">' + esc(ZD[z.id] || "") + "</div></div></div>").join("");
    // Page 5: a sample streak, 4 days in, with the day-7 reward ahead
    $("howStreak").innerHTML = '<div class="hs-top">' + bigFlame(4, false) + '<div class="qs-big">4<span>DAY STREAK</span></div></div>' +
      '<div class="road">' + [1, 2, 3, 4, 5, 6, 7].map(d => '<div class="rd' + (d <= 4 ? " lit" : "") + (d === 5 ? " today" : "") + (d === 7 ? " reward" : "") + '">' +
        (d === 7 ? '<div class="rd-gift">' + G(HEART) + "<b>+1</b></div>" : G(Q.GLYPH_PATHS.flame)) + '<span class="rd-d">' + (d === 5 ? "TODAY" : "DAY " + d) + "</span></div>").join("") + "</div>";
    // Page 6: a podium
    $("howRanks").innerHTML = '<svg class="how-podium" viewBox="0 0 300 150" aria-hidden="true">' + [[20, 62, 2, "#d6dde9"], [110, 34, 1, "#ffcf4d"], [200, 84, 3, "#d08a4e"]].map(([x, y, n, c]) =>
      '<rect x="' + x + '" y="' + (y + 14) + '" width="80" height="' + (136 - y) + '" rx="8" fill="#121a2e" stroke="' + c + '" stroke-width="3"/><circle cx="' + (x + 40) + '" cy="' + y + '" r="20" fill="' + c +
      '"/><text x="' + (x + 40) + '" y="' + (y + 7) + '" text-anchor="middle" font-size="20" font-weight="700" fill="#1a1205">' + n + "</text>").join("") + "</svg>";
    // Dots, buttons, keys and swipe
    $("howDots").innerHTML = Array.from({ length: HOW_PAGES }, (_, k) => '<button class="how-dot" role="tab" aria-label="Page ' + (k + 1) + '"></button>').join("");
    [...$("howDots").children].forEach((d, k) => { d.onclick = () => goHow(k); });
    $("howPrev").onclick = () => goHow(howPage - 1);
    $("howNext").onclick = () => { if (howPage < HOW_PAGES - 1) goHow(howPage + 1); else { show("menuPanel"); play(); } };
    window.addEventListener("keydown", e => {
      if (!$("howPanel").classList.contains("show")) return;
      if (e.key === "ArrowRight") goHow(howPage + 1);
      else if (e.key === "ArrowLeft") goHow(howPage - 1);
      else if (e.key === "Escape") show("menuPanel");
    });
    let sx = null;
    $("howViewport").addEventListener("pointerdown", e => { sx = e.clientX; });
    $("howViewport").addEventListener("pointerup", e => {
      if (sx == null) return;
      const dx = e.clientX - sx; sx = null;
      if (Math.abs(dx) > 50) goHow(howPage + (dx < 0 ? 1 : -1));
    });
  }

  // ---------- Sound: speaker buttons open the sound panel (music / sound effects), M key, button clicks ----------
  function setupSound() {
    const A = root.DashAudio, panel = $("soundPanel");
    if (!A) { ["muteBtn", "hudMuteBtn"].forEach(id => { $(id).style.display = "none"; }); return; }
    let anchor = null;
    const sync = () => {
      document.body.classList.toggle("muted", A.isMuted());
      $("musicTgl").setAttribute("aria-checked", A.musicOn() ? "true" : "false");
      $("sfxTgl").setAttribute("aria-checked", A.sfxOn() ? "true" : "false");
      const t = A.isMuted() ? "Sound off" : !A.musicOn() ? "Music off" : !A.sfxOn() ? "Sound effects off" : "Sound on";
      ["muteBtn", "hudMuteBtn"].forEach(id => { $(id).title = t + " (M)"; });
    };
    const close = () => { panel.classList.remove("show"); anchor = null; };
    const open = btn => {
      anchor = btn; panel.classList.add("show");
      const r = btn.getBoundingClientRect(), w = panel.offsetWidth;
      panel.style.top = Math.round(r.bottom + 8) + "px";
      panel.style.left = Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.right - w))) + "px";
    };
    const onBtn = e => { A.unlock(); if (anchor === e.currentTarget) close(); else open(e.currentTarget); };
    $("muteBtn").onclick = onBtn;
    $("hudMuteBtn").onclick = onBtn;
    $("musicTgl").onclick = () => { A.unlock(); A.setMusic(!A.musicOn()); sync(); };
    $("sfxTgl").onclick = () => { A.unlock(); A.setSfx(!A.sfxOn()); sync(); };
    // Click outside closes the panel; Esc closes it without leaving the screen; any other key (like Space to fly) closes it too
    document.addEventListener("pointerdown", e => { if (anchor && !panel.contains(e.target) && !e.target.closest(".mute-btn")) close(); });
    window.addEventListener("keydown", e => {
      if (!anchor || e.code === "KeyM") return;
      close();
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    window.addEventListener("resize", close);
    // M switches all sound off, or back on
    const toggleAll = () => { A.unlock(); A.setMuted(!A.isMuted()); sync(); if (!A.isMuted()) A.play("click"); };
    window.addEventListener("keydown", e => { if (e.code === "KeyM" && !e.repeat && !/INPUT|TEXTAREA/.test(e.target.tagName)) toggleAll(); });
    // A soft click on menu buttons (not while flying, and not the speaker buttons themselves)
    document.addEventListener("click", e => {
      const b = e.target.closest && e.target.closest("button");
      if (b && !b.classList.contains("mute-btn") && !document.body.classList.contains("flying")) A.play("click");
    });
    sync();
  }

  // ---------- Full screen (button, HUD button, F key) ----------
  function setupFullscreen() {
    const el = document.documentElement;
    const supported = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
    const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
    const toggle = () => {
      try {
        const r = isFull()
          ? (document.exitFullscreen || document.webkitExitFullscreen).call(document)
          : (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
        if (r && r.catch) r.catch(() => {});
      } catch (e) {}
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    };
    const sync = () => {
      document.body.classList.toggle("is-fullscreen", isFull());
      const label = isFull() ? "Exit full screen" : "Full screen";
      document.querySelectorAll(".fs-label").forEach(l => { l.textContent = label; });
      document.querySelectorAll(".fs-btn").forEach(b => { b.title = label + " (F)"; });
    };
    ["fsBtn", "hudFsBtn"].forEach(id => {
      $(id).classList.toggle("unsupported", !supported);
      $(id).onclick = toggle;
    });
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    window.addEventListener("keydown", e => {
      if (!supported || e.repeat || e.code !== "KeyF" || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      toggle();
    });
    sync();
  }

  // ---------- Home screen ----------
  function refreshHome() {
    $("bestValue").textContent = readNum(BEST).toLocaleString() + " m";
    $("pilotChipText").textContent = pilotName();
    $("pilotDot").classList.toggle("on", !!S.pilot && !!S.pilot.codeSaved);
    $("pilotDot").classList.toggle("todo", !!S.pilot && !S.pilot.codeSaved);   // backup code not saved yet
    placeHero();
  }
  // On tall screens, place the home screen rocket in the gap between PLAY and the bottom buttons
  function placeHero() {
    if (!game || innerWidth >= innerHeight) { game && game.setHeroScreenY(null); return; }
    const top = $("playBtn").getBoundingClientRect().bottom, bottom = document.querySelector(".home-bottom").getBoundingClientRect().top;
    game.setHeroScreenY(bottom > top ? ((top + bottom) / 2) / innerHeight : null);
  }

  function play() {
    show(null);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    game.toReady();
  }

  function backToMenu() {
    showEndBar(false);
    S.autoStart = false;
    closeCard();
    S.sessionReq++;
    setFlying(false);
    game.toMenu();
    show("menuPanel");
  }

  // ---------- Game hooks ----------
  function setFlying(on) {
    document.body.classList.toggle("flying", on);
    $("hudMenuBtn").style.display = on ? "none" : "block";
    $("hudFsBtn").style.display = on ? "none" : "";
  }

  function onReady() {
    S.bankLives = Progress.lives();
    game.configure({ bestToBeat: readNum(BEST), bankLives: S.bankLives });
    showEndBar(false);
    closeCard();
    setFlying(false);
    stopReveal();
    S.quests = Progress.view();
    renderQuestStrip();
    requestRunSession();
  }
  function renderReady() {
    setMsg("READY TO FLY", [
      "Best distance: " + readNum(BEST).toLocaleString() + " m",
      S.bankLives ? ["Streak lives: " + S.bankLives + " banked. Used after your Stardust lives run out", "good"] : "",
      S.runStatus.text ? [S.runStatus.text, S.runStatus.kind] : "",
      controlsText(),
      portraitTip(),
      startText(),
    ]);
  }

  function onStart() {
    setFlying(true);
    showEndBar(false);
    S.autoStart = false;
    $("cardBtn").style.display = "none";
    S.lastRun = null;
    $("msg").style.display = "none";
    S.runCounter++;
    // The run's leaderboard session. On a phone the player often taps to fly before the server has answered;
    // then the run waits for that answer (activeWait) and submits with it at the end, instead of being lost.
    S.activeRunId = S.runId;
    S.activeWait = !S.runId && S.sessionWait && S.sessionWait.req === S.sessionReq ? S.sessionWait.promise : null;
    S.startedReq = S.sessionReq;
    S.runId = null;
    stopReveal();
    renderQuestStrip();
    startLiveQuests();
  }

  // The run's session id: known at the start, or still on its way from the server (the run waits for it)
  function runSession() {
    return S.activeRunId ? Promise.resolve(S.activeRunId) : (S.activeWait || Promise.resolve(null));
  }

  function onEnd(result) {
    setFlying(false);
    clearInterval(liveTimer);
    $("questToast").classList.remove("show");
    const prevBest = readNum(BEST);
    rememberRun(result, prevBest);
    writeNum(BEST, Math.max(prevBest, result.meters));
    // Quests, badges, the streak and streak lives are kept in this browser, with a copy on the server (syncSave)
    const earned = Progress.finish(result);
    S.quests = Progress.view();
    gameOver(result, prevBest);
    goNotes(questLines(earned).concat(result.meters > prevBest && S.pilot && !S.pilot.codeSaved ? ["Keep this safe: Home, then tap " + S.pilot.name + " to save your backup code"] : []));
    if (earned.badges.length) revealBadges(earned.badges);
    if (earned.livesEarned) revealBadges([{ lives: earned.livesEarned, day: earned.streakDay }]);
    renderQuestStrip();
    submitRun(result);
    syncSave();
  }

  // Sends the run to the weekly leaderboard
  function submitRun(result) {
    if (!S.activeRunId && !S.activeWait) { goStatus([S.runStatus.text, "warn"]); return; }
    const run = S.runCounter, live = () => run === S.runCounter && game.state === "dead";
    goStatus(["Submitting to the leaderboard...", "wait"]);
    runSession()
      .then(runId => {
        if (!runId) throw new Error("this run was not registered with the leaderboard");
        return apiCall("/run/finish", { runId, meters: result.meters, durationMs: result.durationMs }, S.pilot && S.pilot.token);
      })
      .then(r => {
        if (!live()) return;
        const ok = r.status === "validated";
        if (ok && S.lastRun) S.lastRun.rank = r.rank || null;
        goStatus(ok ? ["This week: rank " + r.rank + " with your best run", "good", r.rank] : ["Not validated: " + (r.reason || r.status), "warn"]);
      })
      .catch(e => { if (live()) goStatus(["Not submitted: " + e.message, "warn"]); });
  }

  // ---------- Game over screen ----------
  // Like other runners: a beat after the crash, then GAME OVER, the distance counting up, the best (or a NEW BEST
  // burst), the run's stats, where it ranks, today's quests, and a big PLAY AGAIN with Share, Ranks and Home.
  let goAnim = null;
  const ZONE_COLORS = { outer: "#4fa8ff", belt: "#d08a4e", drift: "#c58bff", deep: "#3fd0c9", milky: "#ffcf4d" };
  function gameOver(result, prevBest) {
    const z = T.zoneAt(result.meters), value = result.meters;
    const newBest = value > prevBest;   // the very first run counts too: it sets the first best
    const el = $("gameOver");
    el.style.setProperty("--tc", newBest ? "#ffcf4d" : "var(--accent)");   // the card glows gold for a new best
    el.classList.toggle("best", newBest);
    // Best: a NEW BEST burst, the first run, or how far short of it
    const bestBox = $("goBest");
    bestBox.className = "go-best" + (newBest ? " new" : "");
    bestBox.innerHTML = newBest
      ? '<div class="nb">NEW BEST!</div><div class="go-small">' + (prevBest > 0 ? "Previous best " + prevBest.toLocaleString() + " m"
        : "Your first run: the one to beat next time") + "</div>"
      : prevBest <= 0
      ? '<div class="go-small">No distance yet</div>'
      : '<div class="go-bestrow"><span>BEST</span><b>' + Math.max(prevBest, value).toLocaleString() + ' m</b></div><div class="go-bar"><i style="width:' +
        Math.min(100, Math.round((value / prevBest) * 100)) + '%"></i></div><div class="go-small">' + (value === prevBest ? "Equal to your best!" : (prevBest - value).toLocaleString() + " m short of your best") + "</div>";
    // Stats tiles
    const secs = Math.round((result.durationMs || 0) / 1000);
    const tiles = [
      ["TIME", Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0")],
      ["STARDUST", (result.stardust || 0).toLocaleString()],
      ["NEAR MISSES", (result.nearMisses || 0).toLocaleString()],
      ["ZONE", z.zone.name + (z.loop > 1 ? " · loop " + z.loop : ""), ZONE_COLORS[z.zone.id]],
    ];
    $("goStats").style.setProperty("--n", tiles.length);
    $("goStats").dataset.n = tiles.length;
    $("goStats").innerHTML = tiles.map(([k, v, col], i) => '<div class="go-tile' + (k === "ZONE" ? " zone" : "") + '" style="--i:' + i + (col ? ";--zc:" + col : "") + '"><span>' + k + "</span><b>" + esc(v) + "</b></div>").join("");
    $("goNotes").innerHTML = "";
    goStatus(["", ""]);
    renderGoQuests();
    // The total counts up
    cancelAnimationFrame(goAnim);
    const total = $("goTotal"), t0 = performance.now(), dur = Math.min(1400, 500 + value / 8);
    total.textContent = "0";
    total.parentNode.classList.remove("landed");
    const tick = now => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      total.textContent = Math.round(value * e).toLocaleString();
      if (k < 1) goAnim = requestAnimationFrame(tick);
      else total.parentNode.classList.add("landed");   // a small pop when the count lands
    };
    $("msg").style.display = "none";
    clearTimeout(S.goTimer);
    el.classList.remove("show");
    S.goTimer = setTimeout(() => {   // a short beat to see the crash first
      if (game.state !== "dead") return;
      const showCard = () => {
        el.classList.add("show");
        document.body.classList.add("game-over");
        goAnim = requestAnimationFrame(tick);
      };
      if (newBest) showHighScore(value, prevBest, showCard);   // a new best gets its own moment first
      else showCard();
    }, 550);
  }

  // ---------- New high score: full screen, the rocket flies in, tap to go on to the game over card ----------
  let hsDone = null, hsReadyTimer = 0;
  function showHighScore(value, prevBest, done) {
    const el = $("hsScreen");
    if (!$("hsStreaks").children.length) {
      // Speed streaks fly out from the vanishing point, all around, past the rocket (a warp jump)
      let html = "";
      for (let i = 0; i < 28; i++) {
        const a = Math.random() * 360, d = 0.55 + Math.random() * 0.5;
        html += '<i class="hs-streak" style="--a:' + a.toFixed(1) + "deg;--w:" + Math.round(70 + Math.random() * 150) + "px;--h:" + (2 + Math.random() * 3).toFixed(1) +
          "px;--d:" + d.toFixed(2) + "s;--dl:" + (-Math.random() * d).toFixed(2) + 's"></i>';
      }
      // Teal sparkles around where the rocket flies (kept clear of the score at the top)
      for (let i = 0; i < 9; i++) {
        html += '<i class="hs-spark" style="left:' + (22 + Math.random() * 60).toFixed(1) + "%;top:" + (30 + Math.random() * 45).toFixed(1) + "%;--s:" +
          Math.round(10 + Math.random() * 14) + "px;--d:" + (1.2 + Math.random() * 1.2).toFixed(2) + "s;--dl:" + (-Math.random() * 2).toFixed(2) + 's"></i>';
      }
      $("hsStreaks").innerHTML = html;
    }
    $("hsScore").textContent = value.toLocaleString() + " m";
    $("hsSub").textContent = prevBest > 0 ? "Previous best " + prevBest.toLocaleString() + " m" : "Your first best!";
    hsDone = done;
    el.classList.remove("ready", "gone");
    el.classList.add("show");
    sfx("highScore");
    game.celebrate($("hsCanvas"), {
      onVanishPoint: (x, y) => { el.style.setProperty("--vx", x.toFixed(1) + "%"); el.style.setProperty("--vy", y.toFixed(1) + "%"); },
      onFlyAway: () => sfx("hsFlyAway"),
      onGone: () => { el.classList.add("gone"); sfx("hsVanish"); },   // a sparkle where it disappears into the light
    });
    clearTimeout(hsReadyTimer);
    hsReadyTimer = setTimeout(() => el.classList.add("ready"), 1200);   // "Tap to continue" once the rocket has landed
  }
  function closeHighScore(instant) {
    const el = $("hsScreen");
    if (!el.classList.contains("show") || el.classList.contains("closing")) return;
    clearTimeout(hsReadyTimer);
    const done = hsDone; hsDone = null;
    if (game.state === "dead" && done) done();   // the game over card comes in underneath while this fades out
    const finish = () => { el.classList.remove("show", "ready", "closing", "gone"); game.stopCelebrate(); };
    if (instant) finish();
    else { el.classList.add("closing"); setTimeout(finish, 280); }
  }
  function hsContinue() { if ($("hsScreen").classList.contains("ready")) closeHighScore(); }
  // [text, kind ("good" | "warn" | "wait" | ""), rank]
  function goStatus([text, kind, rank]) {
    const el = $("goRank");
    el.className = "go-rank" + (kind ? " " + kind : "") + (text ? "" : " empty");
    el.innerHTML = (rank ? '<span class="go-rk">#' + rank + "</span>" : "") + "<span>" + esc(text || "") + "</span>";
  }
  function goNotes(list) {
    $("goNotes").innerHTML = (list || []).map(l => '<div class="go-note">' + esc(Array.isArray(l) ? l[0] : l) + "</div>").join("");
  }
  // Today's quests on the game over card
  function renderGoQuests() {
    const box = $("goQuests"), r = S.quests;
    if (!r) { box.innerHTML = ""; box.style.display = "none"; return; }
    box.style.display = "";
    box.innerHTML = '<div class="go-qh">TODAY\'S QUESTS <b>' + r.daily.filter(q => q.done).length + "/3</b></div>" + r.daily.map(q =>
      '<div class="go-q' + (q.done ? " done" : "") + '" style="--c:' + q.badge.color + '">' + badgeIcon(q.badge, q.done ? Math.max(0, q.badge.tier) : -1, "mini") +
      '<span class="go-qt">' + esc(q.title) + '</span><span class="go-qbar"><i style="width:' + (q.done ? 100 : Math.round((q.progress / q.target) * 100)) + '%"></i></span>' +
      '<span class="go-qp">' + (q.done ? "Done" : fmtProgress(q)) + "</span></div>").join("");
  }

  // ---------- Run card ----------
  // Built from the finished run. prevBest is the best before this run, so a record run gets the NEW BEST badge.
  function rememberRun(result, prevBest) {
    const z = T.zoneAt(result.meters);
    S.lastRun = {
      portrait: Art.rookieCanvas(),
      name: pilotName(),
      meters: result.meters,
      zoneIndex: z.index, zoneName: z.zone.name, loop: z.loop,
      durationMs: result.durationMs, stardust: result.stardust || 0, nearMisses: result.nearMisses || 0,
      newBest: result.meters > prevBest,
      url: /^https?:$/.test(location.protocol) ? location.host : null,
      rank: null,
      pin: myPin(),
    };
    $("cardBtn").style.display = result.meters > 0 ? "" : "none";
    const hot = S.lastRun.newBest;   // a new best (the first run's too, as the high score screen): the moment to share
    $("cardBtn").classList.toggle("hot", hot);
    $("cardBtnLabel").innerHTML = hot ? '<span class="sb-long">Share your new best</span><span class="sb-short">Share best</span>' : "Share run";
    showEndBar(true);
  }

  // ---------- Game over: PLAY AGAIN restarts straight away ----------
  function showEndBar(on) {
    $("endBar").classList.toggle("show", on);
    if (!on) { clearTimeout(S.goTimer); cancelAnimationFrame(goAnim); $("gameOver").classList.remove("show"); document.body.classList.remove("game-over"); hsDone = null; closeHighScore(true); }
    $("hudMenuBtn").style.display = on || document.body.classList.contains("flying") ? "none" : "block";   // Home in the bar replaces it
    if (on) {
      S.crashedAt = performance.now();
      $("endHint").textContent = isTouch ? "" : "Space or R to play again  ·  Esc for Home";
    }
  }
  function playAgain() {
    if (game.state !== "dead" || performance.now() - (S.crashedAt || 0) < 600) return;   // no accidental restarts
    closeCard();
    showEndBar(false);
    // A ranked run needs its run session from the server first; it starts as soon as that's settled
    S.autoStart = true;
    game.toReady();
  }
  function autoStartIfWaiting() {
    if (S.autoStart && game.state === "ready") { S.autoStart = false; game.start(); }
  }

  let cardCanvas = null, cardFormat = "wide";
  function drawCard() {
    cardCanvas = root.DashCard.render(S.lastRun, cardFormat);
    $("cardImg").src = cardCanvas.toDataURL("image/png");
    $("cardImg").className = cardFormat;
    $("cardFmtWide").classList.toggle("on", cardFormat === "wide");
    $("cardFmtSquare").classList.toggle("on", cardFormat === "square");
  }
  async function openCard() {
    if (!S.lastRun) return;
    await root.DashCard.ready();
    drawCard();
    $("cardShare").style.display = navigator.share ? "" : "none";   // the system share menu, where there is one
    setStatus($("cardStatus"), "");
    $("cardPanel").classList.add("show");
  }
  function closeCard() { $("cardPanel").classList.remove("show"); }
  function setCardFormat(f) { cardFormat = f; if (S.lastRun) drawCard(); }

  const cardName = () => "chog-dash-" + S.lastRun.meters + "m-" + cardFormat + ".png";
  const cardText = () => {
    const r = S.lastRun;
    return "I flew " + r.meters.toLocaleString() + " m in Chog Dash" + (r.rank ? " and I'm #" + r.rank + " this week" : "") + (r.newBest ? " (new best)" : "") + ". Can you beat it? #ChogDash";
  };
  const cardUrl = () => (/^https?:$/.test(location.protocol) ? location.origin + location.pathname : "");
  function cardBlob() { return new Promise(res => cardCanvas.toBlob(res, "image/png")); }

  async function saveCard() {
    if (!cardCanvas) return;
    const url = URL.createObjectURL(await cardBlob());
    const a = document.createElement("a");
    a.href = url; a.download = cardName();
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setStatus($("cardStatus"), "Downloaded " + cardName(), "ok");
  }

  // System share menu (phones): the image goes straight to the app picked, including X
  async function shareCard() {
    if (!cardCanvas) return;
    const file = new File([await cardBlob()], cardName(), { type: "image/png" });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], text: cardText() + (cardUrl() ? " " + cardUrl() : "") });
      else await navigator.share({ text: cardText(), url: cardUrl() || undefined });
    } catch (e) {
      if (e && e.name !== "AbortError") setStatus($("cardStatus"), "Couldn't open sharing here. Use Download instead.", "err");
    }
  }

  // Share to X. On phones with file sharing, the share menu attaches the image (pick X there).
  // Elsewhere X's post link can't carry an image, so the card is copied to the clipboard (or downloaded)
  // and X opens with the text filled in, ready for the image to be pasted.
  function shareToX() {
    if (!cardCanvas) return;
    const touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (touch && navigator.canShare && navigator.share) {
      const probe = new File([new Blob([""], { type: "image/png" })], "x.png", { type: "image/png" });
      if (navigator.canShare({ files: [probe] })) { shareCard(); return; }
    }
    const intent = "https://x.com/intent/post?text=" + encodeURIComponent(cardText()) + (cardUrl() ? "&url=" + encodeURIComponent(cardUrl()) : "");
    const win = window.open(intent, "_blank");   // opened straight away so pop-up blockers allow it
    if (win) win.opener = null;
    const st = $("cardStatus");
    setStatus(st, "Opening X...");
    const copied = navigator.clipboard && window.ClipboardItem
      ? navigator.clipboard.write([new ClipboardItem({ "image/png": cardBlob() })]).then(() => true, () => false)
      : Promise.resolve(false);
    copied.then(ok => {
      if (ok) setStatus(st, "Card copied. In the X post, paste it with Ctrl+V (Cmd+V on a Mac).", "ok");
      else { saveCard().then(() => setStatus(st, "Card downloaded as " + cardName() + ". Attach it to the X post with the image button.", "ok")); }
      if (!win) setStatus(st, st.textContent + " X didn't open (pop-up blocked?): allow pop-ups for this site and press Share to X again.", "err");
    });
  }

  // ---------- Leaderboard run session ----------
  // Every run gets a session from the server when the ready screen shows, and is submitted with it
  async function startSession() {
    if (!S.pilot) await newPilot();
    try { return await apiCall("/run/start", {}, S.pilot.token); }
    catch (e) {
      if (e.status !== 401) throw e;
      await reclaimPilot();
      return apiCall("/run/start", {}, S.pilot.token);
    }
  }
  async function requestRunSession() {
    S.runId = null;
    const req = ++S.sessionReq;
    S.runStatus = { text: "Checking the leaderboard...", kind: "" };
    renderReady();
    const call = startSession();
    S.sessionWait = { req, promise: call.then(r => r.runId, () => null) };
    try {
      const r = await call;
      if (req !== S.sessionReq) return;
      if (S.startedReq !== req) S.runId = r.runId;   // (already flying: that run takes this session, see onStart)
      S.runStatus = { text: "Ranked run: flying as " + S.pilot.name, kind: "good" };
    } catch (e) {
      if (req !== S.sessionReq) return;
      S.runStatus = { text: "Not ranked: " + e.message, kind: "warn" };
    }
    if (game.state === "ready") renderReady();
    autoStartIfWaiting();
  }

  // ---------- Pilot: remembered by the browser, no login ----------
  // The server makes a pilot on the first run. Its token, kept here, says which pilot this browser is; its backup code
  // brings the pilot and its progress to another browser.
  function loadPilot() {
    try { const p = JSON.parse(localStorage.getItem(PILOT)); S.pilot = p && p.token && p.name ? p : null; } catch (e) { S.pilot = null; }
  }
  function setPilot(p) {
    S.pilot = p;
    try { if (p) localStorage.setItem(PILOT, JSON.stringify(p)); else localStorage.removeItem(PILOT); } catch (e) {}
  }
  // The name to show. Until the server has made this browser's pilot (on its first run), it's a made-up one kept here,
  // which the pilot then gets.
  let guestName = null;
  function pilotName() {
    if (S.pilot) return S.pilot.name;
    try { guestName = localStorage.getItem(GUEST) || guestName; } catch (e) {}
    if (!guestName) {
      guestName = "Pilot_" + Math.floor(1e4 + Math.random() * 9e6);
      try { localStorage.setItem(GUEST, guestName); } catch (e) {}
    }
    return guestName;
  }
  let making = null;
  function newPilot(name) {
    loadPilot();   // another tab may have made one meanwhile
    if (S.pilot && !name) return Promise.resolve();
    if (!making) making = apiCall("/pilot", { name: name || pilotName() })
      .catch(e => { if (name || e.status !== 409) throw e; return apiCall("/pilot", {}); })   // number taken: the server picks one
      .then(setPilot).finally(() => { making = null; });
    return making;
  }
  // The server doesn't accept this browser's token any more: use the backup code, or start a new pilot (progress stays)
  async function reclaimPilot() {
    const old = S.pilot;
    if (old && old.code) {
      try {
        const r = await apiCall("/restore", { code: old.code });
        setPilot({ token: r.token, name: r.name, code: old.code, codeSaved: old.codeSaved });
        return;
      } catch (e) { if (e.status !== 404) throw e; }
    }
    setPilot(null);
    await newPilot();
  }

  // Keeps the server's copy of the progress up to date: merges it with this browser's, then stores the result
  async function syncSave() {
    const p = S.pilot;
    if (!p) return;
    try {
      const { save } = await apiCall("/save", {}, p.token);
      if (S.pilot !== p) return;   // another pilot was restored meanwhile
      useSave(save);
      await apiCall("/save", { save: { best: readNum(BEST), quests: Progress.load() } }, p.token);
    } catch (e) {}   // tried again after the next run
  }
  function useSave(save) {
    if (save) {
      writeNum(BEST, Math.max(readNum(BEST), Number(save.best) || 0));
      Progress.merge(save.quests);
    }
    if (game && game.state === "menu") refreshHome();
  }

  let confirmRestore = false;
  function openPilot() {
    $("restoreInput").value = "";
    ["pilotStatus", "codeStatus", "restoreStatus"].forEach(id => setStatus($(id), ""));
    confirmRestore = false;
    renderPilot();
    show("pilotPanel");
  }
  function renderPilot() {
    const p = S.pilot;
    $("pilotInput").value = pilotName();
    $("codeBox").textContent = p ? p.code || "No code yet: press New code" : "Fly a run or save a name to get your code";
    $("codeCopy").disabled = $("codeFile").disabled = !(p && p.code);
    $("codeNew").disabled = !p;
  }
  // Runs a pilot panel action with its button off, and shows an error if it fails
  async function pilotAction(btn, status, fn) {
    $(btn).disabled = true;
    try { await fn($(status)); } catch (e) { setStatus($(status), e.message, "err"); }
    $(btn).disabled = false;
  }
  const savePilot = () => pilotAction("pilotSave", "pilotStatus", async st => {
    const name = $("pilotInput").value.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]{2,15}$/.test(name)) throw new Error("Use 3 to 16 letters, numbers or underscores, starting with a letter.");
    setStatus(st, "Saving...");
    const rename = async () => { const r = await apiCall("/pilot", { name }, S.pilot.token); setPilot(Object.assign({}, S.pilot, r)); };
    if (!S.pilot) { await newPilot(name); syncSave(); }
    else await rename().catch(async e => { if (e.status !== 401) throw e; await reclaimPilot(); await rename(); });
    renderPilot();
    setStatus(st, "Saved. You'll show up as " + S.pilot.name + ".", "ok");
  });
  function codeKept(text) {
    setPilot(Object.assign({}, S.pilot, { codeSaved: true }));
    setStatus($("codeStatus"), text, "ok");
  }
  async function copyCode() {
    try { await navigator.clipboard.writeText(S.pilot.code); codeKept("Copied. Paste it somewhere safe, outside this browser."); }
    catch (e) { setStatus($("codeStatus"), "Couldn't copy here. Write the code down, or download it.", "err"); }
  }
  function downloadCode() {
    const url = URL.createObjectURL(new Blob(["Chog Dash backup code for " + S.pilot.name + "\n\n" + S.pilot.code +
      "\n\nTo restore: open the game, tap the pilot name at the top right, and enter this code.\nAnyone with this code can play as you.\n"], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = "chog-dash-backup-code.txt";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    codeKept("Downloaded chog-dash-backup-code.txt.");
  }
  const replaceCode = () => pilotAction("codeNew", "codeStatus", async st => {
    const { code } = await apiCall("/code", {}, S.pilot.token);
    setPilot(Object.assign({}, S.pilot, { code, codeSaved: false }));
    renderPilot();
    setStatus(st, "New code ready. The old one no longer works.", "ok");
  });
  const restorePilot = () => pilotAction("restoreBtn", "restoreStatus", async st => {
    const code = $("restoreInput").value.trim().toUpperCase();
    if (!code) throw new Error("Enter your backup code.");
    if (!confirmRestore && (S.pilot || readNum(BEST) > 0)) {
      confirmRestore = true;
      setStatus(st, "This replaces " + (S.pilot ? S.pilot.name : "the progress") + " in this browser. Save its backup code first if you want to keep it, then press Restore again.");
      return;
    }
    setStatus(st, "Restoring...");
    const r = await apiCall("/restore", { code });
    confirmRestore = false;
    setPilot({ token: r.token, name: r.name, code, codeSaved: true });
    Progress.clear();
    writeNum(BEST, 0);
    useSave(r.save);
    renderPilot();
    $("restoreInput").value = "";
    setStatus(st, "Welcome back, " + r.name + ". Your progress is restored.", "ok");
  });

  // ---------- Leaderboard view ----------
  // Weekly board: podium for the top 3, rows below, and the player's own standing pinned at the bottom.
  const fmtM = n => Number(n).toLocaleString() + "<small>m</small>";
  const weekLabel = ms => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  let lbWeek = null, lbReq = 0;   // the week shown (null = this week)

  function renderBoard(r) {
    const podium = $("lbPodium"), list = $("lbList");
    podium.innerHTML = ""; list.innerHTML = "";
    if (!r.entries.length) {
      list.innerHTML = '<div class="lb-empty"><div class="t">' + (r.current ? "No pilots yet this week" : "Nobody flew that week") + "</div><p>Fly a run and take the top spot.</p></div>";
      return;
    }
    // Podium in 2, 1, 3 order so first place stands in the middle
    podium.innerHTML = [1, 0, 2].map(i => r.entries[i]).filter(Boolean).map(e =>
      '<div class="pod lb-entry r' + e.rank + (e.mine ? " mine" : "") + '"><div class="medal">' + e.rank + '</div><div class="who"><span class="nm">' + esc(e.name) +
      '</span></div><div class="big">' + fmtM(e.meters) + "</div></div>").join("");
    list.innerHTML = r.entries.slice(3).map(e =>
      '<div class="lb-row lb-entry' + (e.mine ? " mine" : "") + '"><div class="rk">' + e.rank + '</div><div class="names"><div class="who"><span class="nm">' + esc(e.name) +
      '</span></div></div><div class="big">' + fmtM(e.meters) + "</div></div>").join("");
  }

  function renderMe(me) {
    const ranked = me && me.rank;
    $("lbMe").innerHTML = '<div class="bar"><span class="you">YOU</span>' + (ranked ? '<div class="rk">#' + me.rank + "</div>" : "") +
      '<div class="names"><div class="who">' + esc(pilotName()) + "</div>" +
      (ranked ? "" : '<div class="hint">' + "Not ranked this week. Finish a run to get on the board." + "</div>") + "</div>" +
      (ranked ? '<div class="big">' + fmtM(me.meters) + "</div>" : "<button>Fly</button>") + "</div>";
    if (!ranked) $("lbMe").querySelector("button").onclick = play;
  }

  async function openLeaderboard(week) {
    const req = ++lbReq, st = $("lbStatus");
    show("lbPanel");
    $("lbPodium").innerHTML = "";
    $("lbList").innerHTML = '<div class="lb-row skeleton"></div>'.repeat(4);
    st.textContent = ""; st.className = "lb-status";
    renderMe(null);
    try {
      const r = await apiCall("/leaderboard" + (week != null ? "?week=" + week : ""), null, S.pilot && S.pilot.token);
      if (req !== lbReq) return;   // another week was opened meanwhile
      lbWeek = r.week;
      $("lbWeekLabel").textContent = r.current ? "THIS WEEK" : "WEEK OF " + weekLabel(r.startsAt).toUpperCase();
      $("lbWeekInfo").textContent = r.current ? "Resets in " + fmtLeft(r.endsAt - Date.now()) : "";
      $("lbNext").style.visibility = r.current ? "hidden" : "visible";
      renderBoard(r);
      renderMe(r.me);
    } catch (e) {
      if (req !== lbReq) return;
      $("lbList").innerHTML = "";
      st.className = "lb-status err";
      st.textContent = e.offline ? "The leaderboard server isn't reachable from here. It runs on the deployed site (see README)." : e.message;
    }
  }

  // ---------- Quests ----------
  // Rules in js/quests.js, progress on this device in js/progress.js. During a run, completions are predicted from the
  // live run so they can be celebrated straight away.
  const Q = root.DashQuests;
  const G = d => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>';
  const GLYPHS = { pin: G("M9 3h6l-1 6 4 3v2H6v-2l4-3zM12 14v7") };
  Object.keys(Q.GLYPH_PATHS).forEach(k => { GLYPHS[k] = G(Q.GLYPH_PATHS[k]); });
  const DIFF = { easy: "EASY", medium: "MEDIUM", hard: "HARD", weekly: "WEEKLY" };
  let questTimer = null, liveTimer = null, revealTimer = null, revealQueue = [];

  // A badge: the tier's frame shape in its metal, the quest's glyph in its difficulty colour. Not earned: a dim outline.
  function badgeIcon(b, tier, cls) {
    const t = Q.TIERS[tier];
    return '<span class="qbadge' + (t ? " on t-" + t.id : "") + (cls ? " " + cls : "") + '" style="--c:' + b.color + (t ? ";--m:" + t.metal : "") + '">' +
      '<svg viewBox="0 0 48 48" aria-hidden="true"><path class="fr" d="' + Q.SHAPE_PATHS[t ? t.shape : "circle"] + '"/>' +
      '<path class="gl" transform="translate(12 12)" d="' + Q.GLYPH_PATHS[b.glyph] + '"/></svg></span>';
  }
  const tierName = k => (Q.TIERS[k] ? Q.TIERS[k].name : "");
  const fmtClock = ms => { const t = Math.max(0, Math.floor(ms / 1000)); return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); };
  const livesWord = n => n + " " + (n === 1 ? "life" : "lives");
  function fmtLeft(ms) {
    const m = Math.max(0, Math.floor(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
    return d ? d + "d " + h + "h" : h ? h + "h " + (m % 60) + "m" : (m % 60) + "m";
  }
  function fmtProgress(q) {
    const def = Q.ALL[q.id], unit = def.metric === "meters" ? " m" : "";
    if (def.metric === "cleanSeconds" || def.metric === "flySeconds") return fmtClock(q.progress * 1000) + " / " + fmtClock(q.target * 1000);
    return q.progress.toLocaleString() + " / " + q.target.toLocaleString() + unit;
  }
  function questCard(q) {
    const pct = Math.round((q.progress / q.target) * 100);
    return '<div class="qcard d-' + q.difficulty + (q.done ? " done" : "") + '" style="--c:' + q.badge.color + '">' +
      badgeIcon(q.badge, q.badge.tier) +
      '<div class="qmain"><div class="qtop"><span class="qtitle">' + esc(q.title) + '</span><span class="qdiff">' + DIFF[q.difficulty] + "</span></div>" +
      '<div class="qdesc">' + esc(q.desc) + "</div>" +
      '<div class="qbar"><i style="width:' + (q.done ? 100 : pct) + '%"></i></div>' +
      '<div class="qprog">' + (q.done ? "Complete" + (q.badge.tier >= 0 ? " &middot; " + tierName(q.badge.tier) + " badge" : "") : fmtProgress(q)) + "</div></div></div>";
  }

  // Lines for the crash screen: what the run earned
  function questLines(q) {
    const out = [];
    q.completed.forEach(id => { const b = Q.badgeFor(id); if (b) out.push(["Quest complete: " + b.name, "good"]); });
    q.badges.forEach(u => out.push([(u.id === "streak" ? "Streak" : Q.badgeFor(u.id).name) + ": " + tierName(u.tier) + " badge", "good"]));
    if (q.streakDay) out.push(["Streak day " + q.streakDay + "!" + (q.livesEarned ? " +" + q.livesEarned + " streak " + (q.livesEarned === 1 ? "life" : "lives") + " banked" : ""), "good"]);
    else if (q.today === 3 && q.playMsToday < Q.STREAK_PLAY_MS) out.push(["Dailies done. Fly " + fmtClock(Q.STREAK_PLAY_MS - q.playMsToday) + " more today to count it for your streak", ""]);
    if (out.length) $("questBtn").classList.add("has-new");
    return out;
  }

  // ----- Today's quests on the ready screen -----
  function renderQuestStrip() {
    const el = $("questStrip"), r = S.quests;
    const on = !!r && game.state === "ready";   // after a crash the game over card shows them
    if (game.state === "dead") renderGoQuests();
    el.classList.toggle("show", on);
    if (!r) { el.innerHTML = ""; return; }
    const done = r.daily.filter(q => q.done).length;
    el.innerHTML = '<div class="qs-h">TODAY\'S QUESTS <b>' + done + "/3</b></div>" + r.daily.map(q =>
      '<div class="qs-row' + (q.done ? " done" : "") + '" style="--c:' + q.badge.color + '">' + badgeIcon(q.badge, q.done ? Math.max(0, q.badge.tier) : -1, "mini") +
      '<div class="qs-txt"><div class="qs-t">' + esc(q.title) + '</div><div class="qbar"><i style="width:' + (q.done ? 100 : Math.round((q.progress / q.target) * 100)) + '%"></i></div>' +
      '<div class="qs-p">' + (q.done ? "Complete" : fmtProgress(q)) + "</div></div></div>").join("") +
      '<div class="qs-streak' + (r.todayCounted ? " done" : r.streak ? " risk" : "") + '">' + GLYPHS.flame + "<span>" + r.streak + "-day streak &middot; " +
        (r.todayCounted ? "today counted" : (r.streak ? "ends in " + fmtLeft(r.dailyResetAt - r.serverTime) + " &middot; " : "") +
          fmtClock(Math.min(r.playMsToday, r.streakPlayMs)) + " / " + fmtClock(r.streakPlayMs) + " flown") + "</span></div>";
  }

  // ----- During a run: "Quest complete" as soon as the live run reaches a target -----
  function startLiveQuests() {
    clearInterval(liveTimer);
    S.liveDone = new Set();
    liveTimer = setInterval(checkLiveQuests, 400);
  }
  function checkLiveQuests() {
    const live = game.live(), r = S.quests;
    if (!live || !r) return;
    const stats = Q.runStats(live);
    const dailiesNow = r.daily.filter(q => q.done || S.liveDone.has(q.id)).length - r.daily.filter(q => q.done).length;
    r.daily.concat([r.weekly]).forEach(q => {
      const def = Q.ALL[q.id];
      if (q.done || S.liveDone.has(q.id) || def.metric === "runs") return;   // a run counts once it ends
      const v = def.metric === "dailies" ? q.progress + dailiesNow : def.scope === "run" ? stats[def.metric] : q.progress + stats[def.metric];
      if (v >= q.target) { S.liveDone.add(q.id); questToast(q); }
    });
  }
  function questToast(q) {
    const el = $("questToast");
    el.style.setProperty("--c", q.badge.color);
    el.innerHTML = badgeIcon(q.badge, Math.max(0, q.badge.tier), "mini") + '<div><div class="qt-k">QUEST COMPLETE</div><div class="qt-n">' + esc(q.title) + "</div></div>";
    el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
    sfx("quest");
  }
  function sfx(name) { if (root.DashAudio) root.DashAudio.play(name); }

  // ----- After the run: each new badge or tier is revealed in turn -----
  function revealBadges(list) {
    revealQueue = revealQueue.concat(list);
    if (!revealTimer) nextReveal();
  }
  function nextReveal() {
    if ($("hsScreen").classList.contains("show")) { revealTimer = setTimeout(nextReveal, 300); return; }   // after the high score screen
    const el = $("badgeReveal"), u = revealQueue.shift();
    if (!u || game.state !== "dead") { el.classList.remove("show"); revealTimer = null; revealQueue = []; return; }
    if (u.lives) {   // streak lives milestone: a big heart
      el.style.setProperty("--c", "#ff7a3d"); el.style.setProperty("--m", "#ffb27a");
      el.innerHTML = '<div class="br-ring"></div><div class="br-heart">' + G(HEART) + "<b>+" + u.lives + "</b></div>" +
        '<div class="br-k">DAY ' + u.day + ' STREAK</div><div class="br-n">+' + u.lives + " STREAK " + (u.lives === 1 ? "LIFE" : "LIVES") + "</div>";
      el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
      sfx("newBest");
      revealTimer = setTimeout(nextReveal, 2600);
      return;
    }
    const b = Q.badgeFor(u.id);
    el.style.setProperty("--c", b.color);
    el.style.setProperty("--m", Q.TIERS[u.tier].metal);
    el.innerHTML = '<div class="br-ring"></div>' + badgeIcon(b, u.tier, "big") +
      '<div class="br-k">' + (u.tier === 0 ? "NEW BADGE" : tierName(u.tier).toUpperCase() + " BADGE") + '</div><div class="br-n">' + esc(b.name) + "</div>";
    el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
    sfx("badge");
    revealTimer = setTimeout(nextReveal, 2600);
  }
  function stopReveal() { clearTimeout(revealTimer); revealTimer = null; revealQueue = []; $("badgeReveal").classList.remove("show"); }

  // ----- The Quests panel -----
  function openQuests() {
    show("questPanel");
    $("questBtn").classList.remove("has-new");
    S.quests = Progress.view();
    renderQuests(S.quests);
  }

  // ----- Streak card: a flame that grows with the streak, the road to the next streak lives, banked hearts -----
  const HEART = "M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.5-9.5 9-9.5 9z";
  const FLAME_BIG = "M24 4c1 8 10 12 10 22a10 10 0 0 1-20 0c0-6 4-9 4-13 2.4 2 4 4.4 4 7 3-5 2-11 2-16z";
  const FLAME_CORE = "M24 24c.5 3 4 5 4 9a4 4 0 0 1-8 0c0-2.5 1.5-3.5 1.5-5 1 .8 1.6 1.7 1.6 2.7.9-1.7.9-4 .9-6.7z";
  // Flame stages: grows at 7 days, burns hotter at 14, turns blue at 30. Grey when the streak is at risk or not started.
  const flameStage = n => (n >= 30 ? "f4" : n >= 14 ? "f3" : n >= 7 ? "f2" : n >= 1 ? "f1" : "f0");
  function bigFlame(n, risk) {
    return '<div class="sflame ' + flameStage(n) + (risk ? " risk" : "") + '"><svg viewBox="0 0 48 48" aria-hidden="true"><path class="fo" d="' + FLAME_BIG +
      '"/><path class="fi" d="' + FLAME_CORE + '"/></svg></div>';
  }
  function hearts(n, max) {
    const shown = Math.min(n, max || 6);
    return '<span class="hearts">' + Array.from({ length: shown }, () => G(HEART)).join("") + (n > shown ? '<b class="hx">+' + (n - shown) + "</b>" : "") + "</span>";
  }
  // The current 7-day block of the streak (days 1-7, 8-14 ...), with today and the reward box at its end
  function streakRoad(r) {
    const n = r.streak, counted = r.todayCounted;
    const start = counted && n > 0 && n % 7 === 0 ? n - 7 : 7 * Math.floor(n / 7);
    let out = "";
    for (let d = start + 1; d <= start + 7; d++) {
      const lit = d <= n, today = counted ? d === n : d === n + 1, reward = d === start + 7;
      const lives = Q.streakLives(d);
      out += '<div class="rd' + (lit ? " lit" : "") + (today ? " today" : "") + (reward ? " reward" : "") + '">' +
        (reward ? '<div class="rd-gift">' + G(HEART) + "<b>+" + lives + "</b></div>" : G(Q.GLYPH_PATHS.flame)) +
        '<span class="rd-d">' + (today ? "TODAY" : "DAY " + d) + "</span></div>";
    }
    return '<div class="road">' + out + "</div>";
  }
  function streakCard(r) {
    const n = r.streak, risk = n > 0 && !r.todayCounted, doneToday = r.daily.filter(q => q.done).length;
    const status = r.todayCounted ? "Today counts. Come back tomorrow to keep it going."
      : risk ? 'Streak ends in <b id="qsRisk">' + fmtLeft(r.dailyResetAt - r.serverTime) + "</b>. Finish today to keep it."
      : "Finish 3 dailies and fly 5 minutes today to start your streak.";
    return '<div class="qstreak' + (n ? " on" : "") + (risk ? " at-risk" : "") + '">' +
      '<div class="qs-hero">' + bigFlame(n, risk || !n) +
        '<div class="qs-mid"><div class="qs-big">' + n + '<span>DAY STREAK</span></div><div class="qs-d">' + status + "</div></div>" +
        '<div class="qs-best"><span>BEST</span><b>' + r.bestStreak + "</b><span>DAYS</span></div></div>" +
      '<div class="qs-req"><div class="qr' + (doneToday === 3 ? " ok" : "") + '"><span>Dailies</span><b>' + doneToday + " / 3</b>" +
          '<i style="width:' + Math.round((doneToday / 3) * 100) + '%"></i></div>' +
        '<div class="qr' + (r.playMsToday >= r.streakPlayMs ? " ok" : "") + '"><span>Flown today</span><b>' + fmtClock(Math.min(r.playMsToday, r.streakPlayMs)) + " / " + fmtClock(r.streakPlayMs) + "</b>" +
          '<i style="width:' + Math.min(100, Math.round((r.playMsToday / r.streakPlayMs) * 100)) + '%"></i></div></div>' +
      streakRoad(r) +
      '<div class="qs-lives" title="Every 7 days in a row banks streak lives: 7 days +1, 14 days +3, 21 days +5, and so on. They are used after your Stardust lives.">' +
        '<div class="ql-h">STREAK LIVES</div>' + (r.bankLives ? hearts(r.bankLives) : '<span class="ql-none">None banked yet</span>') +
        '<div class="ql-next">Next: ' + G(HEART) + "<b>+" + r.nextLives.lives + "</b> at day " + r.nextLives.at + "</div></div>" +
      (r.nextStreakBadge ? '<div class="qs-d qs-badge-next">Streak badge: next tier at ' + r.nextStreakBadge + " days in a row.</div>" : "") +
    "</div>";
  }

  function renderQuests(r) {
    const skew = r.serverTime - Date.now();
    const doneToday = r.daily.filter(q => q.done).length;
    const mine = {};
    r.badges.forEach(b => { mine[b.id] = b; });
    const all = Q.allBadges().sort((a, b) => (a.id === "streak" ? -1 : b.id === "streak" ? 1 : 0));
    $("questBody").innerHTML = streakCard(r) +
      '<div class="qhead"><span>DAILY</span><span class="qreset" id="qResetDay"></span></div>' +
      r.daily.map(questCard).join("") +
      '<div class="qhead"><span>WEEKLY</span><span class="qreset" id="qResetWeek"></span></div>' +
      questCard(r.weekly) +
      '<div class="qhead"><span>BADGES</span><span class="qreset">' + r.badges.length + " / " + all.length + "</span></div>" +
      '<div class="qtiers">' + Q.TIERS.map((t, k) => badgeIcon({ color: "#a9b1c2", glyph: "star" }, k, "mini") + "<span>" + t.name + "</span>").join("") + "</div>" +
      '<div class="qbadges">' + all.map(b => '<button class="qb' + (mine[b.id] ? " on" : "") + (r.pin === b.id ? " pinned" : "") + '" data-id="' + b.id + '" title="' + esc(b.name) + '">' +
        badgeIcon(b, mine[b.id] ? mine[b.id].tier : -1) + (r.pin === b.id ? '<span class="qpin">' + GLYPHS.pin + "</span>" : "") + "</button>").join("") + "</div>" +
      '<div class="qbinfo" id="qbInfo">Tap a badge to see how to earn it.</div>' +
      '<p class="lb-rule">Every run counts. Your backup code (tap your name on the home screen) keeps your progress safe. Dailies reset at 00:00 UTC, the weekly quest on Monday. Badges level up: Bronze, Silver, Gold, Platinum.</p>';
    [...document.querySelectorAll("#questBody .qb")].forEach(el => { el.onclick = () => badgeInfo(r, el.dataset.id); });
    const tick = () => {
      const now = Date.now() + skew;
      if (now >= r.dailyResetAt) { openQuests(); return; }
      if ($("qsRisk")) $("qsRisk").textContent = fmtLeft(r.dailyResetAt - now);
      $("qResetDay").textContent = "New quests in " + fmtLeft(r.dailyResetAt - now);
      $("qResetWeek").textContent = "Resets in " + fmtLeft(r.weeklyResetAt - now);
    };
    clearInterval(questTimer);
    tick();
    questTimer = setInterval(tick, 30000);
  }

  function badgeInfo(r, id) {
    const b = r.badges.find(x => x.id === id) || Object.assign(Q.badgeFor(id), { tier: -1, count: 0, best: 0 });
    const streak = id === "streak", steps = streak ? Q.STREAK_TIER_AT : Q.QUEST_TIER_AT;
    const have = streak ? b.best : b.count, k = b.tier + 1;
    const next = k < steps.length ? "Next: " + Q.TIERS[k].name + " at " + steps[k] + (streak ? " days in a row (best " + have + ")" : " completions (" + have + "/" + steps[k] + ")") : "Top tier reached";
    $("qbInfo").innerHTML = '<div class="qi-top">' + badgeIcon(b, b.tier) + '<div><b>' + esc(b.name) + "</b>" +
      (b.tier >= 0 ? ' <span class="qi-tier" style="--m:' + Q.TIERS[b.tier].metal + '">' + tierName(b.tier).toUpperCase() + "</span>" : ' <span class="qi-lock">NOT EARNED</span>') +
      '<div class="qi-d">' + esc(b.desc) + "</div><div class=\"qi-d\">" + next + "</div></div></div>";
    if (b.tier >= 0) {
      const btn = document.createElement("button");
      btn.className = "ghost qi-pin";
      btn.textContent = r.pin === id ? "Unpin from my run card" : "Pin to my run card";
      btn.onclick = () => {
        r.pin = Progress.setPin(r.pin === id ? null : id);
        renderQuests(r);
        badgeInfo(r, id);
      };
      $("qbInfo").appendChild(btn);
    }
  }
  // The pinned badge with its tier, for the run card
  function myPin() {
    const r = S.quests, b = r && r.pin && r.badges.find(x => x.id === r.pin);
    return b ? { id: b.id, tier: b.tier } : null;
  }

  root.DashUI = { start, _state: S, _game: () => game };
})(window);
