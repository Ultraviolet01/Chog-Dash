-- Chog Dash leaderboard storage for Supabase.
-- Run once in the Supabase SQL editor (Project > SQL Editor > New query > paste > Run).
-- Safe to run again: it only creates what is missing and replaces the functions.
--
-- The game server calls these functions through Supabase's REST API with the service role key.
-- Browsers never talk to the database: row level security is on with no policies, and the
-- functions can only be run by the service role.

-- Small records: pilot names, hashed backup codes, saved progress and run sessions.
create table if not exists dash_kv (
  key text primary key,
  value jsonb not null,
  expires_at timestamptz            -- null = never expires
);
create index if not exists dash_kv_expires_idx on dash_kv (expires_at) where expires_at is not null;

-- The weekly leaderboard (weeks start Monday 00:00 UTC): one row per pilot per week, their longest validated run.
create table if not exists dash_week_leaderboard (
  week integer not null,
  pilot text not null,
  meters integer not null,
  record jsonb not null,            -- the run that set it (the pilot's name is looked up separately)
  updated_at timestamptz not null default now(),
  primary key (week, pilot)
);
create index if not exists dash_week_leaderboard_rank_idx on dash_week_leaderboard (week, meters desc, updated_at asc);

-- Every submitted run, validated or rejected, with the reason.
create table if not exists dash_runs (
  id bigserial primary key,
  record jsonb not null,
  created_at timestamptz not null default now()
);

alter table dash_kv enable row level security;
alter table dash_runs enable row level security;
alter table dash_week_leaderboard enable row level security;

-- Belt and braces: the public keys get no table access at all (row level security already blocks them)
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on dash_kv, dash_runs, dash_week_leaderboard from anon, authenticated;
    revoke all on sequence dash_runs_id_seq from anon, authenticated;
  end if;
end;
$$;

-- ---------- Key-value ----------
create or replace function dash_kv_get(p_key text) returns jsonb
language sql stable as $$
  select value from dash_kv where key = p_key and (expires_at is null or expires_at > now());
$$;

-- Values for several keys, in the same order (null where missing or expired)
create or replace function dash_kv_mget(p_keys text[]) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(kv.value order by k.ord), '[]'::jsonb)
  from unnest(p_keys) with ordinality as k(key, ord)
  left join dash_kv kv on kv.key = k.key and (kv.expires_at is null or kv.expires_at > now());
$$;

create or replace function dash_kv_set(p_key text, p_value jsonb, p_ttl integer) returns boolean
language sql as $$
  insert into dash_kv (key, value, expires_at)
  values (p_key, p_value, case when p_ttl > 0 then now() + make_interval(secs => p_ttl) end)
  on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at;
  select true;
$$;

-- Set only if the key is missing or expired. Returns true if it was set.
-- Atomic: used so a run is only submitted once and a pilot name is only taken once.
create or replace function dash_kv_set_nx(p_key text, p_value jsonb, p_ttl integer) returns boolean
language plpgsql as $$
declare n integer;
begin
  delete from dash_kv where key = p_key and expires_at is not null and expires_at <= now();
  insert into dash_kv (key, value, expires_at)
  values (p_key, p_value, case when p_ttl > 0 then now() + make_interval(secs => p_ttl) end)
  on conflict (key) do nothing;
  get diagnostics n = row_count;
  -- Tidy up other expired rows now and then
  if random() < 0.02 then delete from dash_kv where expires_at is not null and expires_at <= now(); end if;
  return n > 0;
end;
$$;

create or replace function dash_kv_del(p_key text) returns boolean
language sql as $$
  delete from dash_kv where key = p_key;
  select true;
$$;

-- ---------- Runs ----------
create or replace function dash_run_push(p_record jsonb) returns boolean
language sql as $$
  insert into dash_runs (record) values (p_record);
  select true;
$$;

-- ---------- Weekly leaderboard ----------
-- Keeps the longer run. Returns true if the pilot's best changed.
create or replace function dash_week_best_update(p_week integer, p_pilot text, p_meters integer, p_record jsonb) returns boolean
language plpgsql as $$
declare n integer;
begin
  insert into dash_week_leaderboard (week, pilot, meters, record, updated_at)
  values (p_week, p_pilot, p_meters, p_record, now())
  on conflict (week, pilot) do update set meters = excluded.meters, record = excluded.record, updated_at = now()
    where dash_week_leaderboard.meters < excluded.meters;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- 1-based rank (pilots with a strictly longer run, plus one), or null if not on that week's board
create or replace function dash_week_rank(p_week integer, p_pilot text) returns integer
language sql stable as $$
  select 1 + (select count(*)::integer from dash_week_leaderboard o where o.week = p_week and o.meters > me.meters)
  from dash_week_leaderboard me where me.week = p_week and me.pilot = p_pilot;
$$;

-- One pilot's best run record that week, or null
create or replace function dash_week_best(p_week integer, p_pilot text) returns jsonb
language sql stable as $$
  select record from dash_week_leaderboard where week = p_week and pilot = p_pilot;
$$;

-- Best records, longest first (earlier runs win ties)
create or replace function dash_week_top(p_week integer, p_n integer) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(record order by meters desc, updated_at asc), '[]'::jsonb)
  from (select record, meters, updated_at from dash_week_leaderboard where week = p_week
        order by meters desc, updated_at asc limit p_n) t;
$$;

-- Only the server (service role) may run these. Supabase lets anyone with the public anon key
-- call functions in the public schema unless execute is revoked, so revoke it.
do $$
declare f text;
begin
  foreach f in array array[
    'dash_kv_get(text)', 'dash_kv_mget(text[])', 'dash_kv_set(text,jsonb,integer)',
    'dash_kv_set_nx(text,jsonb,integer)', 'dash_kv_del(text)', 'dash_run_push(jsonb)',
    'dash_week_best_update(integer,text,integer,jsonb)', 'dash_week_rank(integer,text)',
    'dash_week_best(integer,text)', 'dash_week_top(integer,integer)'
  ] loop
    execute 'revoke all on function ' || f || ' from public';
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute 'revoke all on function ' || f || ' from anon, authenticated';
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute 'grant execute on function ' || f || ' to service_role';
    end if;
  end loop;
end;
$$;
