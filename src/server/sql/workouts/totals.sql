SELECT COUNT(DISTINCT w.id) AS workouts, COUNT(s.id) AS sets, COALESCE(SUM(s.weight * s.reps), 0) AS volume
FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id AND s.set_type != 'warmup'
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL
