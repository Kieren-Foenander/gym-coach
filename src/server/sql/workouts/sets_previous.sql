SELECT s.weight, s.reps, s.duration_seconds AS "durationSeconds", s.distance, s.set_type AS type FROM workout_sets s
WHERE s.exercise_id = :exerciseId AND s.set_type != 'warmup' AND s.workout_id = (
  SELECT w.id FROM workouts w JOIN workout_sets s2 ON s2.workout_id = w.id
  WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND w.started_at < :before
    AND s2.exercise_id = :exerciseId AND s2.set_type != 'warmup'
  ORDER BY w.started_at DESC LIMIT 1)
ORDER BY s.set_number, s.id
