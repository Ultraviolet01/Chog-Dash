/*
 * Browser test of pilots (made without a login), backup codes, ranked runs, the weekly leaderboard and saved quests, on the real dev server.
 */
const { chromium } = require('playwright-core');
const { skipHighScore } = require('./high-score.js');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const R = path.join(__dirname, '../../') + '/';
const { startServer } = require(R + 'server/dev.js');
const { createHandlers } = require(R + 'lib/handlers.js');
const { memoryStore } = require(R + 'lib/store.js');

(async () => {
  const store = memoryStore();
  const h = createHandlers({ store, secret: 's' });
  const taken = (await h.pilotSet({ body: { name: 'Taken' } })).token;
  assert.ok(taken);
  const server = await startServer({ port: 3458, handlers: h });
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium', args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1366, height: 768 } });
  await skipHighScore(p);
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/three.min.js', r => r.fulfill({ body: fs.readFileSync(R + 'node_modules/three/build/three.min.js'), contentType: 'application/javascript' }));
  await p.route('**/fonts.googleapis.com/**', r => r.fulfill({ body: '', contentType: 'text/css' }));
  const text = s => p.textContent(s);
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 10000 });
  const has = (id, src) => until(([i, x]) => new RegExp(x).test(document.getElementById(i).textContent), [id, src]);
  const load = async () => { await p.goto('http://localhost:3458/'); await until(() => window.DashUI && DashUI._game()); };
  const crash = () => p.evaluate(() => { const d = DashUI._game()._debug, q = d.player.position; d.spawnAt(q.x, q.y + 0.35, -1, true); });
  const shot = async n => { if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, n + '.png') }); };
  await load();

  // ---------- Pilot name ----------
  const made = await text('#pilotChipText');
  assert.match(made, /^Pilot_\d{5,7}$/, 'a numbered name from the start');
  await load();
  assert.strictEqual(await text('#pilotChipText'), made, 'the browser remembers it');
  await p.click('#playBtn');
  await has('msg', 'Ranked run: flying as Pilot_\\d+');
  await p.click('#hudMenuBtn');
  assert.strictEqual(await text('#pilotChipText'), made, 'a pilot was made for this browser');
  await p.click('#pilotChip');
  await p.fill('#pilotInput', 'x'); await p.click('#pilotSave');
  await has('pilotStatus', '3 to 16');
  await p.fill('#pilotInput', 'taken'); await p.click('#pilotSave');
  await has('pilotStatus', 'taken');
  await p.fill('#pilotInput', 'Rocket_1'); await p.press('#pilotInput', 'Enter');
  await has('pilotStatus', 'Saved.*Rocket_1');
  await shot('pilot');
  await p.click('#pilotBack');
  assert.strictEqual(await text('#pilotChipText'), 'Rocket_1');
  await load();
  assert.strictEqual(await text('#pilotChipText'), 'Rocket_1', 'the name is remembered');

  // ---------- A ranked run ----------
  await p.click('#playBtn');
  await has('msg', 'Ranked run: flying as Rocket_1');
  await shot('ready');
  await p.keyboard.press('Space');
  await until(() => DashUI._game().state === 'playing' && DashUI._game().live().meters > 5);
  await crash();
  await has('goRank', 'This week: rank 1');
  await until(() => document.getElementById('gameOver').classList.contains('show'));
  await p.waitForTimeout(1600);
  await shot('gameover');
  const best = await p.evaluate(() => Number(localStorage.getItem('chogDashPracticeBest')));
  assert.strictEqual(store._runs[0].meters, best, 'the distance on screen is the one ranked');
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('chogDashQuests')));
  assert.ok(saved.quest && saved.quest.playMs > 0, 'quest progress saved on the device');

  // PLAY AGAIN gets a new session first, so the next run is ranked too
  await p.click('#againBtn');
  await until(() => DashUI._game().state === 'playing');
  assert.ok(await p.evaluate(() => !!DashUI._state.activeRunId), 'the restarted run has a session');
  await crash();
  await until(() => DashUI._game().state === 'dead');
  await has('goRank', 'This week: rank 1');
  assert.strictEqual(store._runs.length, 2);

  // ---------- Taking off before the server has answered: the run waits for its session and is still ranked ----------
  await p.route('**/api/run/start', async r => { await new Promise(res => setTimeout(res, 1200)); await r.continue(); });
  await until(() => document.getElementById('gameOver').classList.contains('show'));
  await p.waitForTimeout(700);
  await p.click('#endHomeBtn'); await p.click('#playBtn'); await p.waitForTimeout(150);
  await p.keyboard.press('Space');
  await until(() => DashUI._game().state === 'playing' && DashUI._game().live().meters > 5);
  await crash();
  await until(() => DashUI._game().state === 'dead');
  await has('goRank', 'This week: rank 1');
  assert.deepStrictEqual([store._runs.length, store._runs[0].status], [3, 'validated']);

  // ---------- Leaderboard ----------
  for (const [name, meters] of [['Ace', 90000], ['Bea', 80000], ['Cleo', 70000]]) {   // others already on the board
    const t = (await h.pilotSet({ body: { name } })).token, id = JSON.parse(Buffer.from(t.split('.')[0], 'base64url')).p;
    await store.week(require(R + 'js/rules.js').weekOf(Date.now())).updateBest(id, meters, { pilot: id, meters });
  }
  await until(() => document.getElementById('gameOver').classList.contains('show'));
  await p.waitForTimeout(700);
  await p.click('#endLbBtn');
  await until(() => document.querySelectorAll('#lbPanel .lb-entry').length === 4);
  const rows = await p.evaluate(() => [...document.querySelectorAll('#lbPanel .lb-entry')].map(e => [(e.querySelector('.medal') || e.querySelector('.rk')).textContent, e.querySelector('.nm').textContent, e.classList.contains('mine')]));
  assert.deepStrictEqual(rows, [['2', 'Bea', false], ['1', 'Ace', false], ['3', 'Cleo', false], ['4', 'Rocket_1', true]]);
  assert.match((await text('#lbMe')).replace(/\s/g, ''), /YOU#4Rocket_1/);
  assert.match(await text('#lbWeekInfo'), /Resets in/);
  if (process.env.SHOTS) await p.waitForTimeout(1500);
  await shot('ranks');
  await p.click('#lbPrev'); await has('lbList', 'Nobody flew that week');
  await p.click('#lbNext'); await until(() => document.querySelectorAll('#lbPanel .lb-entry').length === 4);
  await p.click('#lbBack');

  // ---------- Backup code: another browser, with no data, becomes the same pilot ----------
  await until(() => /Rocket_1/.test(document.getElementById('pilotChipText').textContent));
  await p.click('#pilotChip');
  const code = await text('#codeBox');
  assert.match(code, /^(\w{4}-){3}\w{4}$/);
  await shot('backup');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#codeFile')]);
  assert.ok(fs.readFileSync(await dl.path(), 'utf8').includes(code), 'the file has the code');
  // Some progress to bring along (a badge and a streak), saved with the server when the page loads
  await p.evaluate(() => { const d = DashQuests.dayNumber(Date.now()), q = DashProgress.load();
    localStorage.setItem('chogDashQuests', JSON.stringify(Object.assign(q, { badges: { 'd-fly-1000': { count: 5, first: 1 } }, streak: { lastDay: d, count: 8 }, lives: 2, at: Date.now() }))); });
  await Promise.all([p.waitForResponse(r => r.url().endsWith('/api/save') && /best/.test(r.request().postData())), load()]);
  const bestNow = await p.evaluate(() => Number(localStorage.getItem('chogDashPracticeBest')));   // later runs may have gone further
  assert.ok(bestNow >= best);
  await p.evaluate(() => localStorage.clear());
  await load();
  assert.match(await text('#pilotChipText'), /^Pilot_\d+$/, 'browser data deleted');
  assert.strictEqual(await text('#bestValue'), '0 m');
  await p.click('#pilotChip');
  await p.fill('#restoreInput', 'AAAA-BBBB-CCCC-DDDD'); await p.click('#restoreBtn');
  await has('restoreStatus', "doesn't match");
  await p.fill('#restoreInput', code.toLowerCase()); await p.press('#restoreInput', 'Enter');
  await has('restoreStatus', 'Welcome back, Rocket_1');
  await p.click('#pilotBack');
  assert.deepStrictEqual([await text('#pilotChipText'), await text('#bestValue')], ['Rocket_1', bestNow + ' m'], 'name and best are back');
  await p.click('#questBtn');
  assert.match((await text('#questBody')).replace(/\s/g, ''), /8DAYSTREAK/);
  assert.strictEqual(await p.evaluate(() => DashProgress.lives()), 2);
  await p.click('#questBack'); await p.click('#lbBtn'); await has('lbMe', '#4');
  await p.click('#lbBack');

  // ---------- Restoring over another pilot asks first ----------
  await p.click('#pilotChip'); await p.fill('#restoreInput', code); await p.click('#restoreBtn');
  await has('restoreStatus', 'This replaces Rocket_1');

  // ---------- A token the server no longer accepts: the pilot comes back by itself ----------
  await p.unroute('**/api/run/start');
  await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('chogDashPilot')); s.token = s.token.slice(0, -3) + 'xxx'; localStorage.setItem('chogDashPilot', JSON.stringify(s)); });
  await load();
  await p.click('#playBtn'); await has('msg', 'Ranked run: flying as Rocket_1');
  await p.click('#hudMenuBtn');

  // ---------- No server: the game still plays ----------
  await p.route('**/api/**', r => r.abort());
  await p.click('#playBtn');
  await has('msg', 'Not ranked: Leaderboard server not reachable');
  await p.keyboard.press('Space');
  await until(() => DashUI._game().state === 'playing');
  for (let i = 0; i < 40 && await p.evaluate(() => DashUI._game().state === 'playing'); i++) { await crash(); await p.waitForTimeout(250); }   // the 2 streak lives go first
  await until(() => DashUI._game().state === 'dead');
  assert.deepStrictEqual(errs, []);
  console.log('PASS leaderboard');
  await b.close(); server.close();
  process.exit(0);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
