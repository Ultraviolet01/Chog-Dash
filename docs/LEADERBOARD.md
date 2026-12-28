# Leaderboard

## Ranking

- Weekly: resets every Monday 00:00 UTC. Past weeks stay viewable.
- One entry per pilot per week: their longest validated run. Earlier runs win ties. The top 50 are shown.
- A run counts for the week it took off in.
- The Ranks screen has a podium for the top 3, rows from 4th place down, and the player's own standing pinned at the bottom.

## Pilots (no login)

- `POST /api/pilot { name }` without a token (the first run) makes a pilot with the numbered name the browser made up, or one from the server if it's taken or left out, and returns `{ token, name, code }`, kept in the browser. The signed token says which pilot the browser is.
- `POST /api/pilot { name }` with the token renames the pilot. The old name is freed, and past entries show the new one. 3 to 16 letters, numbers or underscores, starting with a letter, unique regardless of letter case.

## Backup codes

- 16 characters (80 random bits), shown as XXXX-XXXX-XXXX-XXXX. Only a hash is stored, so a lost code can't be looked up.
- `POST /api/restore { code }` returns a token, the name and the saved progress. Codes can be used any number of times.
- `POST /api/code` makes a new code and the old one stops working. Browsers already restored stay connected.
- `POST /api/save { save }` stores the progress (best distance, quests, badges, streak) when the page loads and after each run. Two browsers with the same pilot are merged: the newer progress, with the best of both for badges and the streak. It is never used for the leaderboard.

## Flow

1. `POST /api/run/start` (each time the ready screen shows) creates a run session and returns `runId`. If the player takes off before the answer arrives, the run waits for it and is still ranked.
2. `POST /api/run/finish { runId, meters, durationMs }`. The server:
   - accepts each run once, from the same pilot, within 6 hours of the ready screen;
   - rejects a run time longer than the session has existed;
   - rejects a distance faster than the game allows (speed depends only on distance, so the maximum for a run time is known).
3. `GET /api/leaderboard?week=` returns a week's board (this week by default), and with a token also `me`, the pilot's own standing.

Every submission is stored, validated or rejected, with the reason.

## Limits (honest)

- These checks stop casual cheating. They can't prove a run was really played: someone who scripts plausible distances can still submit them.
- There is no rate limiting, so a script could make many pilots.
- Stronger options for later: rate limits, a word filter for names, and replaying recorded inputs on the server.

## Storage

- Production: Supabase (Postgres). Run `supabase/schema.sql` once in its SQL editor. It creates:
  - `dash_week_leaderboard`: one row per pilot per week with their longest run.
  - `dash_runs`: every submitted run.
  - `dash_kv`: pilot names, hashed backup codes, saved progress and run sessions.
- Set `SESSION_SECRET`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` on the server (see `.env.example`).
- Browsers never reach the database: row level security is on with no policies, and only the service role can run the functions.
- In production the server refuses to start without these settings, so data is never silently lost. Local development uses in-memory storage.
