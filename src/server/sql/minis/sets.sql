SELECT id, day, exercise, CASE unit WHEN 'seconds' THEN 'seconds' ELSE 'reps' END AS unit, amount,
  nudge_id AS "nudgeId", created_at AS "createdAt"
FROM mini_sets
WHERE user_id = :userId AND day >= :from AND day <= :to
ORDER BY day, created_at, id
