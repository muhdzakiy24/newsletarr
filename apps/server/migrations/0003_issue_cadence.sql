-- Cadence on issues.
--
-- `period` was a `YYYY-MM` string, which quietly assumed monthly forever. It now
-- holds a cadence-tagged key (`2026-07` or `2026-W31`) and the resolved window
-- travels with the row. Storing the boundaries rather than re-deriving them from
-- the key matters for the deletion gate: "was this item announced at least
-- minNoticeDays ago" is answered against the issue that announced it, and that
-- answer must not change if TZ is ever reconfigured.
--
-- Existing rows are monthly by construction — that was the only shape the code
-- could produce — so the default backfills them correctly.
ALTER TABLE issues ADD COLUMN cadence      TEXT NOT NULL DEFAULT 'monthly';
ALTER TABLE issues ADD COLUMN period_start INTEGER;
ALTER TABLE issues ADD COLUMN period_end   INTEGER;
