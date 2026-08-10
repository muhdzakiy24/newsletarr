-- Milestone 4: a publishing schedule per Discord target.
--
-- The schedule lives on the target rather than in a queue of future issues.
-- These five columns plus the clock are enough to answer "should this target have
-- an issue for the current period by now", and `issues.idempotency_key` already
-- makes publishing that issue twice impossible. A queue would need a reaper for
-- every period that never publishes, and — worse — inserting a `scheduled` row in
-- advance would consume the idempotency key before the send, which is exactly the
-- race the UNIQUE constraint is there to lose.
--
-- `schedule_day` is an ISO day-of-week (1 = Monday) under a weekly cadence and a
-- day-of-month under a monthly one; the cadence decides which, so one column
-- carries both. The request schema caps it at 28 rather than clamping in code,
-- because "the 31st" has no correct answer in February.
--
-- Hour granularity only: a digest that goes out at 09:00 instead of 09:17 is not
-- a feature. Default 9 rather than 0 because the library sync runs at 04:00, so
-- anything earlier publishes yesterday's view of the library.
--
-- No per-target timezone: periods are evaluated in the install's local time, and
-- a per-target zone would mean per-target period boundaries.
--
-- `schedule_refresh` is the edit-in-place switch — once the issue is out, re-render
-- and PATCH it daily for the rest of the period so late arrivals show up in the
-- post people have already read.
--
-- Existing targets get schedule_enabled = 0: an upgrade must never start posting
-- into somebody's channel on its own.
ALTER TABLE discord_targets ADD COLUMN schedule_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discord_targets ADD COLUMN schedule_cadence TEXT    NOT NULL DEFAULT 'monthly';
ALTER TABLE discord_targets ADD COLUMN schedule_day     INTEGER NOT NULL DEFAULT 1;
ALTER TABLE discord_targets ADD COLUMN schedule_hour    INTEGER NOT NULL DEFAULT 9;
ALTER TABLE discord_targets ADD COLUMN schedule_refresh INTEGER NOT NULL DEFAULT 1;
