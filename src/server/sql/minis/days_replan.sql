-- Whether every target of the day is done, worked out from the sets there are at the moment it runs: the
-- same rule as isMet in src/domain/minis.ts, matching names by the key JavaScript made (exerciseKey) rather
-- than SQLite's own lower(), which only knows ASCII. The same expression is in every query that asks it:
-- days_recompute, days_recompute_open, days_replan, nudge_add and nudge_still_wanted.
-- Moves the plan on from the value read (:from), unless someone else already has, the settings changed, or the
-- day is not as :dayIs needs it: 'met', 'open', or 'any' for either.
UPDATE mini_days SET next_nudge_at = :to
WHERE user_id = :userId AND day = :day AND next_nudge_at IS :from::nullable(int)
  AND EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_revision = :revision AND mini_open_from <= :day)
  AND (:dayIs::text = 'any' OR (
    SELECT CASE WHEN COUNT(*) > 0 AND SUM(
      CASE WHEN COALESCE((
        SELECT SUM(s.amount) FROM mini_sets s
        WHERE s.user_id = mini_days.user_id AND s.day = mini_days.day AND s.unit = json_extract(t.value, '$.unit')
          AND s.exercise_key = json_extract(t.value, '$.key')
      ), 0) >= json_extract(t.value, '$.daily') THEN 0 ELSE 1 END
    ) = 0 THEN 1 ELSE 0 END
    FROM json_each(mini_days.targets) t
  ) = (:dayIs::text = 'met'))
RETURNING day
