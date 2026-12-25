SELECT w.id, w.plan_day_id AS "planDayId", w.name, w.started_at AS "startedAt", w.finished_at AS "finishedAt", w.notes,
  COUNT(s.id) AS "setCount", COALESCE(SUM(s.weight * s.reps), 0) AS volume
FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id AND s.set_type != 'warmup'
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL
GROUP BY w.id ORDER BY w.started_at DESC LIMIT :limit
