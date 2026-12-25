-- A weight no rep went up with says nothing about what can be lifted. A timed carry has a time instead.
SELECT s.weight, s.reps, s.created_at AS date
FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND s.exercise_id = :exerciseId
  AND s.set_type != 'warmup' AND s.weight > 0 AND (s.reps > 0 OR s.duration_seconds > 0 OR s.distance > 0)
ORDER BY s.created_at, s.id
