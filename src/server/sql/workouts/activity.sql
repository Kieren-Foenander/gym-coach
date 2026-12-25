SELECT w.started_at AS "startedAt", COALESCE(SUM(s.weight * s.reps), 0) AS volume,
  (SELECT GROUP_CONCAT(e.name, :separator::text) FROM workout_sets ks
    JOIN exercises e ON e.id = ks.exercise_id WHERE ks.workout_id = w.id) AS "exerciseNames"
FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id AND w.started_at >= :volumeSince AND s.set_type != 'warmup'
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL
GROUP BY w.id ORDER BY w.started_at
