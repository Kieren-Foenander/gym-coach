-- One query, the last thing before a nudge is posted: the browser is still this user's, with the same keys, and
-- the push is still wanted.
-- Only while the run may still send: it holds the claim, the day is not done, the settings are the ones it
-- planned under, the exercise it asks for is not done either, and no workout has begun.
-- Whether every target of the day is done, worked out from the sets there are at the moment it runs: the
-- same rule as isMet in src/domain/minis.ts, matching names by the key JavaScript made (exerciseKey) rather
-- than SQLite's own lower(), which only knows ASCII. The same expression is in every query that asks it:
-- days_recompute, days_recompute_open, days_replan, nudge_add and nudge_still_wanted.
SELECT id FROM push_subscriptions
WHERE id = :id AND user_id = :userId AND p256dh = :p256dh AND auth = :auth
  AND EXISTS (SELECT 1 FROM mini_days WHERE user_id = :userId AND day = :day AND next_nudge_at = :claim
    AND (
      SELECT CASE WHEN COUNT(*) > 0 AND SUM(
        CASE WHEN COALESCE((
          SELECT SUM(s.amount) FROM mini_sets s
          WHERE s.user_id = mini_days.user_id AND s.day = mini_days.day AND s.unit = json_extract(t.value, '$.unit')
            AND s.exercise_key = json_extract(t.value, '$.key')
        ), 0) >= json_extract(t.value, '$.daily') THEN 0 ELSE 1 END
      ) = 0 THEN 1 ELSE 0 END
      FROM json_each(mini_days.targets) t
    ) = 0)
  AND EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_revision = :revision AND mini_open_from <= :day)
  AND COALESCE((SELECT SUM(amount) FROM mini_sets WHERE user_id = :userId AND day = :day
    AND exercise_key = :exerciseKey AND unit = :unit), 0) < :target
  AND NOT EXISTS (SELECT 1 FROM workouts WHERE user_id = :userId AND finished_at IS NULL AND started_at > :trainingSince)
