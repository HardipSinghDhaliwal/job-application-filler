-- schema.sql — run once in the Supabase SQL editor.
--
-- Every table is keyed on user_id and gated by row-level security, so the
-- anon key shipped in the extension grants nothing on its own: a request only
-- ever sees rows belonging to the JWT that made it. That policy IS the security
-- boundary, which is why every table below declares one and none are left open.
--
-- The service_role key must never appear in the extension.

-- ════════════════════════════════════════════════════════════════════════════
-- profiles — one row per user. Settings + non-sensitive profile fields.
-- Whole-row last-write-wins; `data` is a jsonb bag so adding a profile field
-- to the extension never needs a migration here.
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.profiles (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  data        jsonb       not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  device_id   text
);

alter table public.profiles enable row level security;

drop policy if exists profiles_own on public.profiles;
create policy profiles_own on public.profiles
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ════════════════════════════════════════════════════════════════════════════
-- jobs — one row per tracked job. Rows, not a blob, so a merge is an insert
-- rather than a whole-array conflict.
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.jobs (
  id                text        not null,
  user_id           uuid        not null references auth.users(id) on delete cascade,
  url_key           text        not null default '',
  title             text        not null default '',
  company           text        not null default '',
  location          text        not null default '',
  url               text        not null default '',
  status            text        not null default 'Saved',
  saved_at          date,
  applied_at        date,
  notes             text        not null default '',
  source            text        not null default '',
  -- Moves ONLY when status moves. Merges resolve status on this column, never
  -- on updated_at: a device holding a stale row did not change the status, so
  -- its status_changed_at is old by definition and loses even if it pushed an
  -- unrelated edit more recently.
  status_changed_at timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  device_id         text,
  -- Set on the losing row when two devices saved the same posting offline.
  merged_into       text,
  primary key (user_id, id)
);

alter table public.jobs enable row level security;

drop policy if exists jobs_own on public.jobs;
create policy jobs_own on public.jobs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- The double-save resolver. Two devices offline, same posting, different ids:
-- the second insert hits this index instead of creating a duplicate row.
create unique index if not exists jobs_user_urlkey_live
  on public.jobs (user_id, url_key)
  where url_key <> '' and deleted_at is null;

create index if not exists jobs_user_updated on public.jobs (user_id, updated_at);

-- A client clock that is wrong must not pin a status forever, so anything more
-- than 5 minutes ahead of the server is clamped on the way in. It still has to
-- be client-written: a status set on day 1 and pushed on day 3 must keep its
-- day-1 time, or it would outrank a genuine day-2 change from the other device.
create or replace function public.clamp_job_clock()
returns trigger language plpgsql as $$
begin
  if new.status_changed_at > now() + interval '5 minutes' then
    new.status_changed_at := now();
  end if;
  if new.updated_at > now() + interval '5 minutes' then
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists jobs_clamp_clock on public.jobs;
create trigger jobs_clamp_clock before insert or update on public.jobs
  for each row execute function public.clamp_job_clock();

-- ════════════════════════════════════════════════════════════════════════════
-- usage_log — append-only token/cost records. Immutable, so no merge exists:
-- the union of both devices is always the right answer.
--
-- Syncs because the spend budget is evaluated against this log. Left local, a
-- daily cap of 500K tokens becomes 500K per machine.
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.usage_log (
  id            text        not null,
  user_id       uuid        not null references auth.users(id) on delete cascade,
  ts            timestamptz not null,
  provider      text        not null default '',
  model         text        not null default '',
  feature       text        not null default '',
  input_tokens  integer     not null default 0,
  output_tokens integer     not null default 0,
  total_tokens  integer     not null default 0,
  cost_usd      numeric(12,6),
  usage_missing boolean     not null default false,
  device_id     text,
  primary key (user_id, id)
);

alter table public.usage_log enable row level security;

drop policy if exists usage_own on public.usage_log;
create policy usage_own on public.usage_log
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create index if not exists usage_user_ts on public.usage_log (user_id, ts);

-- ════════════════════════════════════════════════════════════════════════════
-- secure_blobs — the encrypted tier.
--
-- `ciphertext` is AES-GCM output produced in the browser under a key derived
-- from a passphrase this server never receives. Postgres cannot read it and
-- neither can anyone with database access. `salt` is public by design; it is
-- the PBKDF2 salt and is useless without the passphrase.
--
-- One row per logical blob so the resume PDF does not force a rewrite of the
-- PII bag every time a checkbox changes.
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.secure_blobs (
  user_id     uuid        not null references auth.users(id) on delete cascade,
  name        text        not null,             -- 'pii' | 'resume' | 'pdf' | 'tailoredHistory'
  ciphertext  text        not null,             -- base64: iv || AES-GCM payload
  updated_at  timestamptz not null default now(),
  device_id   text,
  primary key (user_id, name)
);

alter table public.secure_blobs enable row level security;

drop policy if exists secure_own on public.secure_blobs;
create policy secure_own on public.secure_blobs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ════════════════════════════════════════════════════════════════════════════
-- crypto_meta — the PBKDF2 salt and a verifier, one row per user.
--
-- The verifier is a known plaintext encrypted under the derived key. It lets a
-- new device tell "wrong passphrase" from "corrupt data" without the server
-- ever learning the passphrase or being able to test guesses itself.
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.crypto_meta (
  user_id     uuid        primary key references auth.users(id) on delete cascade,
  salt        text        not null,
  iterations  integer     not null default 600000,
  verifier    text        not null,
  -- The recovery code wraps the same AES key under its own salt. Storing the
  -- wrapped key is safe: it is useless without the code, which is shown once at
  -- setup and never transmitted or stored anywhere else.
  recovery_salt    text,
  recovery_wrapped text,
  created_at  timestamptz not null default now()
);

alter table public.crypto_meta enable row level security;

drop policy if exists crypto_own on public.crypto_meta;
create policy crypto_own on public.crypto_meta
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ════════════════════════════════════════════════════════════════════════════
-- Tombstone purge. A device offline longer than this does a full resync
-- instead of a delta, so dropping old tombstones cannot resurrect anything.
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.purge_job_tombstones()
returns void language sql security definer as $$
  delete from public.jobs
  where deleted_at is not null and deleted_at < now() - interval '90 days';
$$;

-- Optional, needs pg_cron enabled:
--   select cron.schedule('purge-tombstones','0 4 * * *',
--                        'select public.purge_job_tombstones()');
