-- Whether every target of the day is done, worked out from the sets there are at the moment it runs: the
-- same rule as isMet in src/domain/minis.ts, matching names by the key JavaScript made (exerciseKey) rather
-- than SQLite's own lower(), which only knows ASCII. The same expression is in every query that asks it:
-- days_recompute, days_recompute_open, days_replan, nudge_add and nudge_still_wanted.
UPDATE mini_days SET
  met = (
    SELECT CASE WHEN COUNT(*) > 0 AND SUM(
      CASE WHEN COALESCE((
        SELECT SUM(s.amount) FROM mini_sets s
        WHERE s.user_id = mini_days.user_id AND s.day = mini_days.day AND s.unit = json_extract(t.value, '$.unit')
          AND s.exercise_key = json_extract(t.value, '$.key')
      ), 0) >= json_extract(t.value, '$.daily') THEN 0 ELSE 1 END
    ) = 0 THEN 1 ELSE 0 END
    FROM json_each(mini_days.targets) t
  ),
  -- A day that had run out of nudges plans again when more is now needed, such as after a set was removed.
  next_nudge_at = CASE WHEN next_nudge_at = 0 AND (
    SELECT CASE WHEN COUNT(*) > 0 AND SUM(
      CASE WHEN COALESCE((
        SELECT SUM(s.amount) FROM mini_sets s
        WHERE s.user_id = mini_days.user_id AND s.day = mini_days.day AND s.unit = json_extract(t.value, '$.unit')
          AND s.exercise_key = json_extract(t.value, '$.key')
      ), 0) >= json_extract(t.value, '$.daily') THEN 0 ELSE 1 END
    ) = 0 THEN 1 ELSE 0 END
    FROM json_each(mini_days.targets) t
  ) = 0 THEN NULL ELSE next_nudge_at END
WHERE user_id = :userId AND day >= (SELECT mini_open_from FROM users WHERE id = :userId)
  AND EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_write_token = :token)
