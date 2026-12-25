-- Left out when its key was taken back, or when its nudge already has an answer (a unique index).
INSERT OR IGNORE INTO mini_sets (user_id, day, exercise, exercise_key, unit, amount, nudge_id, client_key, created_at)
SELECT :userId, :day::text, :exercise::text, :exerciseKey::text, :unit::text, :amount::int, :nudgeId::nullable(int),
  :clientKey::nullable(text), :createdAt::int
WHERE NOT EXISTS (SELECT 1 FROM mini_removed_keys WHERE user_id = :userId AND client_key = :clientKey::nullable(text))
RETURNING id, day, exercise, CASE unit WHEN 'seconds' THEN 'seconds' ELSE 'reps' END AS unit, amount,
  nudge_id AS "nudgeId", created_at AS "createdAt"
