-- The set already in for a nudge or under a client key.
SELECT id, day, exercise, CASE unit WHEN 'seconds' THEN 'seconds' ELSE 'reps' END AS unit, amount,
  nudge_id AS "nudgeId", created_at AS "createdAt"
FROM mini_sets
WHERE user_id = :userId AND (nudge_id = :nudgeId::nullable(int) OR client_key = :clientKey::nullable(text))
LIMIT 1
