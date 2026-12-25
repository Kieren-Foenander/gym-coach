-- A weight no rep went up with says nothing about what the user can lift, so it is left out. Cardio and
-- timed carries have no reps either, but a weight of 0, a time or a distance.
-- The best is the Epley estimate, the same formula as estimateOneRepMax.
SELECT s.exercise_id AS "exerciseId",
  MAX(CASE WHEN w.id = :workoutId
    THEN s.weight * (1 + CASE WHEN s.reps > 1 THEN s.reps / 30.0 ELSE 0 END) END) AS here,
  MAX(CASE WHEN w.started_at < :startedAt
    THEN s.weight * (1 + CASE WHEN s.reps > 1 THEN s.reps / 30.0 ELSE 0 END) END) AS before
FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND s.set_type != 'warmup'
  AND (s.reps > 0 OR s.weight = 0 OR s.duration_seconds > 0 OR s.distance > 0)
  AND s.exercise_id IN (SELECT exercise_id FROM workout_sets WHERE workout_id = :workoutId)
GROUP BY s.exercise_id
