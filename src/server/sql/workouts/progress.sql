-- A weight no rep went up with says nothing about what the user can lift, so it is left out. Cardio and
-- timed carries have no reps either, but a weight of 0, a time or a distance.
SELECT w.id AS "workoutId", w.started_at AS "startedAt", s.weight, s.reps, s.duration_seconds AS "durationSeconds", s.distance
FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND s.exercise_id = :exerciseId AND s.set_type != 'warmup'
  AND (s.reps > 0 OR s.weight = 0 OR s.duration_seconds > 0 OR s.distance > 0)
ORDER BY w.started_at, s.id
