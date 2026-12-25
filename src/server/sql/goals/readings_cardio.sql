-- Each session's time at its average pace over :distance, from those that covered at least :atLeast.
SELECT COALESCE(s.duration_seconds * :distance::real / s.distance, 0) AS value, s.created_at AS date
FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND s.exercise_id = :exerciseId
  AND s.set_type != 'warmup' AND s.duration_seconds > 0 AND s.distance > 0 AND s.distance >= :atLeast
ORDER BY s.created_at, s.id
