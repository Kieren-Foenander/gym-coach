SELECT w.id, w.name, w.started_at AS "startedAt",
  (SELECT GROUP_CONCAT(e.name, :separator::text) FROM workout_sets ks
    JOIN exercises e ON e.id = ks.exercise_id WHERE ks.workout_id = w.id) AS "exerciseNames"
FROM workouts w
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL
ORDER BY w.started_at
