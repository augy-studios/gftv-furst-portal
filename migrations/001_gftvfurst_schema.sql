-- 001_gftvfurst_schema.sql
--
-- GFTV FURST (furst.globalfurry.tv), first schema.
-- Run once in the Supabase SQL editor, in the same project as OneLink GFTV.
-- Every table this app owns carries the gftvfurst_ prefix so it cannot collide
-- with the gftvonelink_, gftvhello_, gftvjobs_ and gftvlinks_ tables that
-- share the project.
--
-- The furcon list itself is NOT stored here. OneLink syncs the GFTV FURST
-- Google Sheet into gftvonelink_furcons every day at 02:00 SGT, and this app
-- only reads that table (and OneLink's furcons_sync setting). What this file
-- creates is what FURST adds on top:
--
--   gftvfurst_con_state  The last seen copy of each con's name, status and
--                        dates. The daily cron compares it with the current
--                        list to find what changed, then updates it.
--   gftvfurst_changes    An append-only log of those changes (new con, status
--                        change, date change, removed). Shown on the site as
--                        "Recent updates" and used for notifications.
--   gftvfurst_settings   Small key/value state. 'daily_run' holds the last
--                        cron run's summary.
--
-- Devices, Telegram chats and sent markers live in Vercel KV, not here.
--
-- RLS is enabled on every table with no policies, so the anon and
-- authenticated keys can read nothing. Only the service role key, which lives
-- in the Vercel environment and never in the browser, gets through.
--
-- This file is never edited after it has been run. Changes go in 002 onwards.

begin;

-- ---------------------------------------------------------------------------
-- Snapshot of each con, for change detection
-- ---------------------------------------------------------------------------

create table if not exists gftvfurst_con_state (
  -- The same id OneLink uses: <year>-<10 character hash>.
  id             text primary key,
  year           integer,
  name           text,
  region         text,
  country        text,
  status         text,
  start_date     date,
  end_date       date,
  date_text      text,
  first_seen_at  timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Change log
-- ---------------------------------------------------------------------------

create table if not exists gftvfurst_changes (
  id           bigint generated always as identity primary key,
  con_id       text not null,
  kind         text not null check (kind in ('new', 'status', 'dates', 'removed')),
  name         text,
  year         integer,
  country      text,
  -- What changed: { status } or { start, end, dateText } before and after.
  -- Null before for 'new', null after for 'removed'.
  before       jsonb,
  after        jsonb,
  detected_at  timestamptz not null default now()
);

create index if not exists gftvfurst_changes_detected_at_index on gftvfurst_changes (detected_at desc);
create index if not exists gftvfurst_changes_con_id_index on gftvfurst_changes (con_id);

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

create table if not exists gftvfurst_settings (
  key         text primary key,
  value       jsonb,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Row level security: on, with no policies
-- ---------------------------------------------------------------------------

alter table gftvfurst_con_state enable row level security;
alter table gftvfurst_changes   enable row level security;
alter table gftvfurst_settings  enable row level security;

commit;

-- Rollback, if this ever has to be undone before anything depends on it:
--
-- begin;
-- drop table if exists gftvfurst_settings, gftvfurst_changes, gftvfurst_con_state;
-- commit;
