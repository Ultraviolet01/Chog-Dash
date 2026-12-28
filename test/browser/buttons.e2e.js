/*
 * Clicks through the home screen and a run and checks each button does what it should, on the real dev server:
 * how to play, sound, leaderboard, quests, PLAY, Menu, PLAY AGAIN, Share, Ranks, Home and the keyboard shortcuts.
 * (Pilot names and ranked runs: leaderboard.e2e.js.)
 */
const { chromium } = require('playwright-core');
const { skipHighScore } = require('./high-score.js');
const fs = require('fs');
const path = require('path');
const R = path.join(__dirname, '../../') + '/';
const { startServer } = require(R + 'server/dev.js');
const { createHandlers } = require(R + 'lib/handlers.js');
const { memoryStore } = require(R + 'lib/store.js');

const checks = [];
function ok(name, cond, detail) {
  checks.push({ name, pass: !!cond });
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
}

(async () => {
  const server = await startServer({ port: 3457, handlers: createHandlers({ store: memoryStore(), secret: 's' }) });
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium', args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1366, height: 768 } });
  await skipHighScore(p);   // the first crash sets a new best: tap through its screen
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/three.min.js', r => r.fulfill({ body: fs.readFileSync(R + 'node_modules/three/build/three.min.js'), contentType: 'application/javascript' }));
  await p.route('**/fonts.googleapis.com/**', r => r.fulfill({ body: '', contentType: 'text/css' }));
  const text = s => p.textContent(s);
  const visible = s => p.isVisible(s);
  const state = () => p.evaluate(() => DashUI._game().state);
  const panelShown = id => p.evaluate(id => document.getElementById(id).classList.contains('show'), id);

  await p.goto('http://localhost:3457/');
  await p.waitForTimeout(1200);

  // ---------- Home screen ----------
  ok('home screen shows on load', await panelShown('menuPanel'));
  await p.click('#howBtn'); await p.waitForTimeout(200);
  ok('howBtn opens How to play on page 1 (Fly)', await panelShown('howPanel') && (await text('#howStep')) === '1 / 6' && /FLY/.test(await text('#howPanel')));
  ok('page 1 shows keyboard keys and the mouse on desktop', (await p.$$('#howControls .keycap')).length === 8 && !!(await p.$('#howControls .how-mouse')));
  await p.click('#howNext'); await p.waitForTimeout(450);
  ok('howNext goes to page 2', (await text('#howStep')) === '2 / 6');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(450);
  ok('arrow key goes to page 3 (pickups with real icons)', (await text('#howStep')) === '3 / 6' && (await p.$$('#howPickups .pk img')).length === 8);
  await p.click('#howPrev'); await p.waitForTimeout(450);
  ok('howPrev goes back', (await text('#howStep')) === '2 / 6');
  await p.click('#howDots button:nth-child(6)'); await p.waitForTimeout(450);
  ok('dots jump to the last page, where Next becomes PLAY', (await text('#howStep')) === '6 / 6' && (await text('#howNext')) === 'PLAY');
  ok('last page explains the streak: 5 minutes, lives at 7/14/21 days', /5 minutes flown/.test(await text('#howPanel')) && /14 days \+3/.test(await text('#howPanel')) && (await p.$$('#howStreak .rd')).length === 7);
  ok('zones page lists all five zones with lengths', /Outer Space 2 min/.test((await text('#howZones')).replace(/\s+/g, ' ')) && (await p.$$('#howZones .zn')).length === 5);
  await p.click('#howBack'); await p.waitForTimeout(200);
  ok('howBack returns home', await panelShown('menuPanel') && !(await panelShown('howPanel')));
  // Sound: the speaker button opens a panel with Music and Sound effects switches; M toggles all; choices are remembered
  const sw = id => p.evaluate(i => document.getElementById(i).getAttribute('aria-checked'), id);
  await p.click('#muteBtn'); await p.waitForTimeout(250);
  ok('muteBtn opens the sound panel', await visible('#soundPanel') && (await sw('musicTgl')) === 'true' && (await sw('sfxTgl')) === 'true');
  await p.click('#musicTgl'); await p.waitForTimeout(150);
  ok('music switch turns only the music off', !(await p.evaluate(() => DashAudio.musicOn())) && (await p.evaluate(() => DashAudio.sfxOn())) && (await sw('musicTgl')) === 'false'
    && (await p.evaluate(() => localStorage.getItem('chogDashMusic'))) === '0' && !(await p.evaluate(() => document.body.classList.contains('muted'))));
  await p.click('#sfxTgl'); await p.waitForTimeout(150);
  ok('both switches off = muted (speaker shows off)', (await p.evaluate(() => DashAudio.isMuted())) && (await p.evaluate(() => document.body.classList.contains('muted')))
    && (await p.evaluate(() => localStorage.getItem('chogDashSfx'))) === '0');
  await p.keyboard.press('Escape'); await p.waitForTimeout(150);
  ok('Esc closes the sound panel and stays home', !(await visible('#soundPanel')) && await panelShown('menuPanel'));
  await p.keyboard.press('KeyM'); await p.waitForTimeout(100);
  ok('M key turns all sound back on', (await p.evaluate(() => DashAudio.musicOn() && DashAudio.sfxOn())) && !(await p.evaluate(() => document.body.classList.contains('muted'))));
  await p.click('#muteBtn'); await p.waitForTimeout(200);
  ok('panel shows both switches on after M', (await sw('musicTgl')) === 'true' && (await sw('sfxTgl')) === 'true');
  await p.mouse.click(20, 400); await p.waitForTimeout(150);
  ok('clicking outside closes the sound panel', !(await visible('#soundPanel')));
  ok('audio engine running after a click', await p.evaluate(() => !!DashAudio._ctx() && DashAudio._ctx().state === 'running'));
  await p.waitForTimeout(1500);
  const trk = await p.evaluate(() => DashAudio._track());
  ok('background music is the recorded track, streaming (not the synth fallback)', trk.state === 'playing' && !trk.paused && trk.time > 0 && !trk.synth, JSON.stringify(trk));

  await p.click('#lbBtn'); await p.waitForTimeout(600);
  ok('lbBtn opens leaderboard', await panelShown('lbPanel'), await text('#lbStatus'));
  ok('leaderboard loads from server (empty board message)', /No pilots yet/.test(await text('#lbList')));
  ok('own standing bar asks for a pilot name', /Pick a pilot name/.test(await text('#lbMe')));
  await p.click('#lbBack'); await p.waitForTimeout(200);
  ok('lbBack returns home', await panelShown('menuPanel'));

  await p.click('#questBtn'); await p.waitForTimeout(300);
  ok('questBtn opens the quests: 3 dailies, 1 weekly, 37 badges', await panelShown('questPanel') && (await p.$$('#questBody .qcard')).length === 4 && (await p.$$('#questBody .qb')).length === 37);
  await p.click('#questBody .qb >> nth=0'); await p.waitForTimeout(100);
  ok('tapping a badge explains it', /NOT EARNED/.test(await text('#qbInfo')));
  await p.click('#questBack'); await p.waitForTimeout(200);
  ok('questBack returns home', await panelShown('menuPanel'));

  // ---------- PLAY, HUD menu button, Space shortcuts ----------
  await p.click('#playBtn'); await p.waitForTimeout(400);
  ok('playBtn opens the ready screen', (await state()) === 'ready' && /READY TO FLY/.test(await text('#msg')));
  ok('ready screen shows today\'s quests', (await p.$$('#questStrip .qs-row')).length === 3);
  ok('hudMenuBtn visible on ready screen', await visible('#hudMenuBtn'));
  await p.click('#hudMenuBtn'); await p.waitForTimeout(300);
  ok('hudMenuBtn (ready) returns home', await panelShown('menuPanel') && (await state()) === 'menu');
  await p.keyboard.press('Space'); await p.waitForTimeout(300);
  ok('Space on home screen plays', (await state()) === 'ready');
  await p.keyboard.press('Space'); await p.waitForTimeout(300);
  ok('Space on ready screen starts the run', (await state()) === 'playing');
  ok('hudMenuBtn hidden while flying', !(await visible('#hudMenuBtn')));
  // Crash on purpose
  await p.evaluate(() => { const d = DashUI._game()._debug, q = d.player.position; d.spawnAt(q.x, q.y + 0.35, -6, false); });
  await p.waitForFunction(() => DashUI._game().state === 'dead', null, { timeout: 5000 });
  await p.waitForFunction(() => document.getElementById('gameOver').classList.contains('show'), null, { timeout: 5000 });
  ok('crash shows the game over screen', /GAME OVER/.test(await text('#gameOver')) && /Not ranked: pick a pilot name/.test(await text('#goRank')));
  ok('Menu button hidden on the game-over screen (Home replaces it)', !(await visible('#hudMenuBtn')));
  await p.waitForTimeout(700);
  await p.click('#endHomeBtn'); await p.waitForTimeout(300);
  ok('endHomeBtn returns home', await panelShown('menuPanel') && (await state()) === 'menu');
  ok('best chip updated after the run', /\d+ m/.test(await text('#bestValue')), await text('#bestValue'));

  // ---------- Game over buttons and restarts ----------
  const crash = async () => {
    await p.evaluate(() => { const d = DashUI._game()._debug, q = d.player.position; d.spawnAt(q.x, q.y + 0.35, -1, true); });
    await p.waitForFunction(() => DashUI._game().state === 'dead', null, { timeout: 5000 });
    await p.waitForFunction(() => document.getElementById('gameOver').classList.contains('show'), null, { timeout: 5000 });
    await p.waitForTimeout(700);   // retries are ignored for 0.6 s after a crash, so a frantic click doesn't skip the result
  };
  await p.click('#playBtn'); await p.waitForTimeout(300);
  await p.click('#gameCanvas'); await p.waitForTimeout(300);
  ok('click on the game starts the run', (await state()) === 'playing');
  await crash();
  ok('game over shows PLAY AGAIN, Share run, Ranks and Home', await visible('#againBtn') && await visible('#cardBtn') && await visible('#endLbBtn') && await visible('#endHomeBtn'));
  await p.click('#cardBtn');
  await p.waitForFunction(() => document.getElementById('cardImg').naturalWidth === 1200, null, { timeout: 5000 });
  await p.click('#cardFmtSquare');
  await p.waitForFunction(() => document.getElementById('cardImg').naturalWidth === 1080, null, { timeout: 5000 });
  ok('cardBtn opens the run card, wide and square', await panelShown('cardPanel'));
  await p.click('#cardClose'); await p.waitForTimeout(200);
  await p.click('#againBtn'); await p.waitForTimeout(300);
  ok('againBtn restarts straight away', (await state()) === 'playing' && !(await visible('#endBar')));
  await crash();
  await p.keyboard.press('KeyR'); await p.waitForTimeout(300);
  ok('R restarts after a crash', (await state()) === 'playing');
  await crash();
  await p.click('#endLbBtn'); await p.waitForTimeout(600);
  ok('endLbBtn opens the leaderboard', await panelShown('lbPanel') && (await state()) === 'menu');
  await p.click('#lbMe button'); await p.waitForTimeout(200);
  ok('"Pick a name" opens the pilot name screen', await panelShown('pilotPanel'));
  await p.click('#pilotBack'); await p.waitForTimeout(400);
  ok('Back returns to the leaderboard', await panelShown('lbPanel'));
  await p.click('#lbBack'); await p.waitForTimeout(200);

  ok('no page errors', errs.length === 0, errs.join(' | '));
  await b.close(); server.close();
  const failed = checks.filter(c => !c.pass);
  console.log((failed.length ? 'FAIL' : 'PASS') + ' buttons: ' + (checks.length - failed.length) + '/' + checks.length + ' checks');
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
