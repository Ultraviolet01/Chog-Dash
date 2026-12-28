# Chog Dash

A 3D space dodge game for the browser. You ride a rocket through open space with Rookie, the pilot, and dodge asteroids and debris for as long as you can.

Play it at https://chog-dash.vercel.app (desktop and phone browsers, nothing to install).

## Home screen

- Live 3D scene with Rookie on the rocket, and a big PLAY button. Space or Enter also plays.
- Top: your best distance and your pilot name.
- Bottom: Ranks (leaderboard), Quests and How to play.

## No login: the browser remembers you

- Open the game and play. Every browser gets its own made-up name (Pilot_12345), and every run counts for the weekly leaderboard. Tap the name on the home screen to change it.
- Your best run of the week ranks. The board resets every Monday 00:00 UTC.
- **Backup code:** the same screen shows a code to copy or download. Enter it in another browser or computer, or after clearing your browser data, to get your name, rank, best distance, quests, badges and streak back. Anyone with the code can play as you; New code replaces it.
- Without a server the game plays the same, with progress saved in the browser only.
- Details in [docs/LEADERBOARD.md](docs/LEADERBOARD.md).

## Quests, badges and streak

- Each day: 3 daily quests (easy, medium, hard), the same for everyone. Each week: 1 weekly quest. Dailies reset at 00:00 UTC, the weekly on Monday.
- Goals change every time a quest comes round, so a year brings hundreds of different dailies and a different weekly every week. It needs no upkeep and carries on after that.
- Each quest earns a badge that levels up: Bronze, Silver, Gold, Platinum (1, 5, 15 and 40 completions). One earned badge can be pinned to your run card.
- A day counts for the streak when all 3 dailies are done and you flew at least 5 minutes.
- Every 7 days in a row bank streak lives (+1, +3, +5 ...), used once a run's Stardust lives are gone.
- Progress is kept in the browser (`js/progress.js`), with a copy on the server for the backup code. Rules and quest pools are in `js/quests.js`.

## Controls

- Mouse: move the mouse and the rocket follows it, up, down, left and right. Clicking only starts a run.
- Keyboard: W/A/S/D or the arrow keys move the rocket up, down, left and right. It stays where it is when you let go.
- Click or Space starts a run.
- After a crash: PLAY AGAIN (or Space, R, a click or a tap) restarts straight away. Share run, Ranks and Home sit under it; Esc also goes Home.
- Full screen: press F or use the full-screen button (home screen and in-game). Esc or F again to leave. The mouse cursor hides while you fly.
- Whichever you used last (mouse or keyboard) is in control.
- P or Esc pauses. M turns all sound on or off.
- Touch screens: drag to fly the rocket in any direction.
- There is no boost. Speed rises on its own as you travel further.

## Run card

- After every run, Share run makes a share card:
  - Rookie front and centre, with your pilot name and pinned badge
  - one huge number: the distance
  - NEW BEST badge on a record run, and the leaderboard rank once the server validates the run
  - stats row: time, Stardust, near misses
  - the zone path: how far through the five zones the run got (and the loop)
  - "Beat my run" with the game's address
- Two formats: Wide 1200x675 (shows uncropped in an X post) and Square 1080x1080.
- Buttons:
  - **Share to X**: on phones it opens the share menu with the image attached (pick X). On desktop X's post page opens with the text filled in and the card is copied, ready to paste with Ctrl+V / Cmd+V (X's post link can't carry an image itself). If copying isn't allowed, the card is downloaded instead.
  - **Share...**: the system share menu, where the browser has one.
  - **Download**: saves the PNG.

## Performance

- The game lowers its render resolution on its own if the frame rate stays under 45 fps.
- Add `?fps` to the address (for example `index.html?fps`) to show the frame rate and quality level in the corner.

## Pickups

Nothing spawns in the first 10 seconds of a run. Pickups can appear anywhere, risky spots included.

| Pickup | What it does |
|---|---|
| Stardust | Every 100 gives an extra life (hold up to 3). A crash with a life continues the run with 2 s of protection. Resets each run. |
| Golden Horn | Rare, worth 50 Stardust. |
| Dash | Speed burst (x1.8) that smashes through anything in its path, huge asteroids included, for 3 s. |
| Magnet | Pulls in Stardust and Golden Horns nearby for 10 s. |
| Slow-Mo | Slows the whole game (x0.6) for 6 s. |
| Nova | Clears every small obstacle on screen; huge asteroids stay. |
| Radar | Outlines incoming obstacles through the dark for 12 s. Only appears in the Deep Cosmic Zone. |
| Mystery Box | Turns into a random power-up. |

- Power-ups float inside wobbling water bubbles that pop when collected. Stardust spins and twinkles; Golden Horns sway and pulse.

- A power-up appears every 20 to 30 seconds. The same power-up is never on screen twice at once.
- Grabbing a power-up that is already running adds its time (for example, a second Dash adds 3 s).
- Active power-ups show as icons with countdown rings; the Stardust meter and lives are at the bottom.
- Tuning is in `js/config.js` (`game.pickups`). The leaderboard server allows for Dash when checking distances.

## Zones

The run passes through five zones that repeat in order. Each zone lasts longer than the one before: 1:00, 1:15, 1:45, 2:30, 3:30, then 4:45 on loop 2 (each step adds 15 seconds more than the last). Speed keeps rising the whole time.

| Zone | Length (first loop) | Runs from | Scenery | Obstacles |
|---|---|---|---|---|
| 1. Outer Space | 1:00 | 0:00 to 1:00 | Blue and violet nebula, black hole | Balanced mix of asteroids and debris |
| 2. Asteroid Belt | 1:15 | 1:00 to 2:15 | Rock fields streaming past on both sides, dusty light | Nearly all asteroids, more huge ones |
| 3. Galactic Drift | 1:45 | 2:15 to 4:00 | Cyan and teal nebula | Mostly debris, drifting hard sideways |
| 4. Deep Cosmic Zone | 2:30 | 4:00 to 6:30 | Dark violet, larger black hole | Shorter view distance, so obstacles appear later |
| 5. Milky Way | 3:30 | 6:30 to 10:00 | The whole Milky Way spiral glowing ahead, warm starlight | Everything drifts, more huge rocks |
| Loop 2 starts | 4:45, 6:15 ... | from 10:00 | | |

- Times assume the game runs at full speed; zone boundaries are fixed distances worked out from these times, so a slow machine reaches them a little later.
- Each zone change is a moment: a warp gate in the next zone's colour appears about 125 m ahead, nothing spawns around it, and flying through it fires a warp burst, a flash in the zone's colour, a quick scenery switch and an ENTERING banner.
- The HUD shows the current zone and loop.
- Every zone keeps a reachable safe path.
- Zone order and timing are in `js/config.js`; obstacle mixes in `js/game.js` (`ZONE_RULES`); looks in `js/scenery.js` (`LOOKS`).

## Boost cards

- Metres flown (1 XP each), near misses (10) and Stardust (2) fill the BOOST bar. When it's full the game stops and you pick 1 of 3 cards. The first pick comes at 400 XP, and each one after needs 70% more than the last.
- **Reroll** once per pick for 3 different cards, or skip. With nothing picked in 10 seconds the run goes on. Everything ahead is cleared when it does.
- Cards last for that run only: shields, an extra life, longer or more frequent power-ups, double Stardust, faster steering and more. None makes the rocket faster, so distances stay comparable.
- Cards, their odds and the XP needed are in `js/cards.js`.

## Gameplay rules

- A hit uses a life if you have one (Stardust lives first, then streak lives); with no lives left, it ends the run. Touching the screen edges does not.
- Speed rises with distance for the whole run: gently to x2.25 over the first two minutes (x1.6 after one minute), then it keeps climbing, more slowly the further you go (about x2.4 in Zone 3, x2.7 in Zone 5, x2.9 on loop 2).
- To keep it fair at high speed, obstacles appear further ahead (about 2.4 s of warning), steering gets faster, and obstacle groups never come closer together in time than at x2.25.
- Obstacles get denser with distance (groups of 1, then 2, then 3), and closer together until about 6,300 m (about 3 minutes in).
- Every obstacle group leaves a reachable safe path.
- Near misses flash on screen. They are feedback only and do not change the distance.

## Running it

- Game only: open `index.html` in a browser (needs internet for three.js).
- Game and leaderboard: `npm install`, `npm run dev`, then open http://localhost:3000. Without Supabase settings the leaderboard is kept in memory.
- Deploy: the repo is ready for Vercel (static files plus one `api/` function for every route).
  1. Create a Supabase project and run `supabase/schema.sql` in its SQL editor (run it again after updates).
  2. Set the variables in `.env.example` on Vercel: `SESSION_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.

## Checks and tests

- `npm test`: unit and API tests (speed and zone rules, quests, pilot names, run checks, leaderboard, and the database schema on a real Postgres engine).
- `npm run test:browser`: headless browser tests of the controls, zones, pickups, buttons, phones, full screen, backup codes and ranked runs.

## Project layout

- `index.html`, `css/`, `js/`, `audio/`: the game (no build step).
  - `js/config.js`: shared tuning. `js/rules.js`: speed, distance and zone rules (shared with the server).
  - `js/quests.js`, `js/progress.js`: quest rules, and progress kept in the browser.
  - `js/game.js`, `js/scenery.js`, `js/pickups.js`, `js/art.js`, `js/audio.js`: the game, space scenery, pickups, Rookie's art, sound.
  - `js/ui.js`, `js/card.js`: menus and flow, the run card.
- `api/`, `lib/`: leaderboard server (one Vercel function, `api/router.js`, that vercel.json routes every API path to).
- `supabase/schema.sql`: the leaderboard database.
- `server/dev.js`: local server for the game plus API.
- `docs/`: art and leaderboard design.
