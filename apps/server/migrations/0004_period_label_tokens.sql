-- Retire hardcoded month wording from the seeded templates.
--
-- The first seed wrote titles like "New in {{monthName}} {{year}}", which was
-- fine while monthly was the only cadence and reads as a lie the moment a target
-- is switched to weekly ("New in July 2026" over a post covering one week).
-- `{{periodLabel}}` renders correctly for both.
--
-- Restricted to rows the operator has never touched (`updated_at = created_at`),
-- because rewriting someone's edited copy is worse than leaving a stale token in
-- it — and `{{monthName}}` still resolves either way.
UPDATE templates
SET config_json = replace(config_json, '{{monthName}} {{year}}', '{{periodLabel}}')
WHERE updated_at = created_at AND config_json LIKE '%{{monthName}} {{year}}%';

UPDATE templates
SET config_json = replace(config_json, '{{monthName}}', '{{periodLabel}}')
WHERE updated_at = created_at AND config_json LIKE '%{{monthName}}%';

-- "On the way next month:" has the same problem in the Upcoming intro.
UPDATE templates
SET config_json = replace(config_json, 'On the way next month:', 'On the way:')
WHERE updated_at = created_at AND section = 'upcoming';
