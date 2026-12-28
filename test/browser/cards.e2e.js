/*
 * Browser test of boost cards: earning a pick, choosing, the one reroll, skipping, the timer, what cards do, and that a
 * pick never moves the rocket, ends the run or counts as flying time.
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const R = path.join(__dirname, '../../');

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium', args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const three = fs.readFileSync(path.join(R, 'node_modules/three/build/three.min.js'));
  await p.route('**/three.min.js', r => r.fulfill({ body: three, contentType: 'application/javascript' }));
  const ev = (f, a) => p.evaluate(f, a);
  const shown = () => ev(() => document.getElementById('boostCards').classList.contains('show'));
  const waitShown = on => p.waitForFunction(v => document.getElementById('boostCards').classList.contains('show') === v, on, { timeout: 15000 });
  const names = () => ev(() => [...document.querySelectorAll('.bc-card b')].map(e => e.textContent));
  const pick = async () => { await ev(() => DashUI._game()._debug.openPick()); await waitShown(true); };
  const shot = async n => { if (process.env.SHOTS) { await p.waitForTimeout(600); await p.screenshot({ path: path.join(process.env.SHOTS, n + '.png') }); } };
  const until = f => p.waitForFunction(f, null, { timeout: 15000 });
  await p.goto('file://' + path.join(R, 'index.html'));
  await until(() => window.DashUI && DashUI._game());

  // Every hand is 3 different cards, a reroll deals 3 others, and used-up cards don't come back
  const deck = await ev(() => { const C = DashCards; let bad = 0;
    for (let i = 0; i < 500; i++) {
      const h = C.draw({ guardian: 1, life: 1 }).map(c => c.id), n = C.draw({}, h).map(c => c.id);
      if (new Set(h).size !== 3 || new Set(n).size !== 3 || h.some(x => x === 'guardian' || x === 'life' || n.includes(x))) bad++;
    }
    return { bad, next: [0, 1, 2].map(C.nextAt) }; });
  assert.deepStrictEqual(deck, { bad: 0, next: [400, 1080, 2236] });

  await p.click('#playBtn'); await p.waitForTimeout(300);
  await p.mouse.click(500, 320);
  await ev(() => { window.__keep = setInterval(() => DashUI._game()._debug.obstacles().forEach(o => { if (!o.keep) o.mesh.position.z = 60; }), 16); });
  await until(() => DashUI._game().state === 'playing');

  // ---------- Reaching 400 XP opens the first pick by itself ----------
  await ev(() => DashUI._game()._debug.setMeters(390));
  await waitShown(true);
  assert.strictEqual(await p.textContent('#xpLevel'), 'BOOST 1');
  await shot('cards');
  const at0 = await ev(() => { const g = DashUI._game(); return [g.live().meters, g.live().durationMs, g._debug.player.position.x]; });
  // Holding S (steer down) or pressing Space, P or Escape doesn't pick, skip or pause
  await p.keyboard.down('KeyS'); await p.keyboard.down('KeyS'); await p.keyboard.up('KeyS');
  for (const k of ['Space', 'KeyP', 'Escape']) await p.keyboard.press(k);
  assert.ok(await shown() && !(await ev(() => document.getElementById('pauseBox').classList.contains('show'))));

  // ---------- The reroll: once, with 3 different cards ----------
  const first = await names();
  await p.click('#bcReroll');
  const second = await names();
  assert.strictEqual(second.length, 3);
  assert.ok(!second.some(n => first.includes(n)), first + ' -> ' + second);
  assert.ok(await p.isDisabled('#bcReroll'));
  assert.strictEqual(await p.textContent('#bcReroll'), 'Reroll used');
  await p.keyboard.press('KeyR');
  assert.deepStrictEqual(await names(), second, 'R can\'t reroll again');
  await shot('cards-rerolled');
  assert.deepStrictEqual(await ev(() => { const g = DashUI._game(); return [g.live().meters, g.live().durationMs, g._debug.player.position.x]; }), at0, 'the world and the clock stand still');

  // ---------- Choosing with the mouse: the run goes on, the rocket stays put ----------
  await p.click('.bc-card >> nth=2');
  await waitShown(false);
  await p.waitForTimeout(300);
  const g1 = await ev(() => { const g = DashUI._game(); return { state: g.state, paused: g.paused, x: g._debug.player.position.x, xp: document.getElementById('xpLevel').textContent }; });
  assert.deepStrictEqual([g1.state, g1.paused, g1.xp], ['playing', false, 'BOOST 2']);
  assert.ok(Math.abs(g1.x - at0[2]) < 0.5, 'the rocket did not fly to the card: ' + at0[2] + ' -> ' + g1.x);

  // ---------- Reroll, pick and skip from the keyboard ----------
  await pick();
  const h1 = await names();
  await p.keyboard.press('KeyR');
  assert.ok(!(await names()).some(n => h1.includes(n)), 'each pick has its own reroll');
  await p.keyboard.press('Digit1');
  await waitShown(false);
  await pick(); await p.keyboard.press('KeyX'); await waitShown(false);

  // ---------- What the cards do ----------
  const take = async id => { await ev(id => { const C = DashCards.CARDS, all = C.splice(0); C.push(...all.filter(c => c.id === id)); window.__all = all; }, id);
    await pick(); await p.keyboard.press('Digit1'); await waitShown(false);
    await ev(() => { DashCards.CARDS.splice(0); DashCards.CARDS.push(...window.__all); }); };
  const lives0 = await ev(() => DashUI._game()._debug.pickups.stats().lives), sh0 = await ev(() => DashUI._game()._debug.shields());
  await take('shield');
  assert.strictEqual(await ev(() => DashUI._game()._debug.shields()), sh0 + 1);
  assert.ok(await p.isVisible('#shieldBox'));
  await shot('shield');
  await ev(() => { const d = DashUI._game()._debug, q = d.player.position; d.spawnAt(q.x, q.y + 0.35, -2, false).keep = true; });
  await p.waitForFunction(n => DashUI._game()._debug.shields() === n, sh0, { timeout: 5000 });
  assert.deepStrictEqual(await ev(() => [DashUI._game().state, DashUI._game()._debug.pickups.stats().livesUsed]), ['playing', 0], 'the shield takes the hit, not a life');
  await ev(() => DashUI._game()._debug.pickups._debug.addStardust(1000));   // Stardust lives at their cap
  const capped = await ev(() => DashUI._game()._debug.pickups.stats());
  await ev(() => DashUI._game()._debug.pickups.giveLife());
  const after = await ev(() => DashUI._game()._debug.pickups.stats());
  assert.deepStrictEqual([after.lives, after.bankLives], [capped.lives + 1, capped.bankLives], 'a card life never touches the streak lives');
  assert.ok(capped.lives >= lives0);
  await take('freeze');
  assert.ok(await ev(() => DashUI._game()._debug.pickups.slowed()), 'Cryo Field starts Slow-Mo');
  await ev(() => DashUI._game()._debug.pickups.mod({ dustDouble: 20 }));
  const d0 = await ev(() => DashUI._game()._debug.pickups.stats().stardust);
  await ev(() => { const d = DashUI._game()._debug, q = d.player.position; d.pickups._debug.setNext(1e9, 1e9, 1e9); d.pickups._debug.items().forEach(i => { i.sprite.position.z = 999; }); d.pickups._debug.spawn('stardust', null, q.x, q.y + 0.35, -3); });
  await p.waitForFunction(n => DashUI._game()._debug.pickups.stats().stardust > n, d0, { timeout: 5000 });
  assert.strictEqual(await ev(() => DashUI._game()._debug.pickups.stats().stardust) - d0, 2, 'double Stardust');

  // ---------- Not picking: the run goes on after 10 seconds, and the clock waits while the player is away ----------
  await ev(() => { document.hasFocus = () => false; });
  await pick();
  await p.waitForTimeout(1500);
  assert.strictEqual(await p.textContent('#bcTNum'), '10', 'waits while the window is in the background');
  await ev(() => { delete document.hasFocus; });
  const t0 = Date.now();
  await waitShown(false);
  assert.ok(Date.now() - t0 > 8500);
  assert.strictEqual(await ev(() => DashUI._game().state), 'playing');

  // ---------- A new run starts with no cards ----------
  await take('shield');
  await ev(() => { clearInterval(window.__keep); const g = DashUI._game(); g.endRun(); });
  await until(() => DashUI._game().state === 'dead');
  await ev(() => DashUI._game().toReady());
  assert.deepStrictEqual(await ev(() => [DashUI._game()._debug.shields(), document.getElementById('xpLevel').textContent]), [0, 'BOOST 1']);

  assert.deepStrictEqual(errs, []);
  console.log('PASS cards');
  await b.close();
})().catch(e => { console.error('FAIL', e.stack); process.exit(1); });
