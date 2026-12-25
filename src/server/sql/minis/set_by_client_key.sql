-- Any set logged under this key, as its own or as an answer it was given (mini_set_keys).
SELECT s.id, s.day, s.exercise, CASE s.unit WHEN 'seconds' THEN 'seconds' ELSE 'reps' END AS unit, s.amount,
  s.nudge_id AS "nudgeId", s.created_at AS "createdAt"
FROM mini_sets s JOIN mini_set_keys k ON k.set_id = s.id
WHERE k.user_id = :userId AND k.client_key = :clientKey AND s.user_id = :userId
