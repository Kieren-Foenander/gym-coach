-- Every set, and a row with no set for each exercise that has a note but no sets, such as one skipped with a reason.
SELECT * FROM (
  SELECT w.id, w.name, w.started_at AS "startedAt", w.finished_at AS "finishedAt", w.notes, e.name AS "exerciseName",
    s.id AS "setId", s.weight, s.reps, s.rpe, s.duration_seconds AS "durationSeconds", s.distance, s.note,
    s.set_type AS type, n.body AS "exerciseNote"
  FROM workouts w
  JOIN workout_sets s ON s.workout_id = w.id
  JOIN exercises e ON e.id = s.exercise_id
  LEFT JOIN workout_exercise_notes n ON n.workout_id = w.id AND n.exercise_id = s.exercise_id
  WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND w.started_at >= :since
    AND (:exercise::nullable(text) IS NULL OR e.name = :exercise::nullable(text))
  UNION ALL
  SELECT w.id, w.name, w.started_at, w.finished_at, w.notes, e.name, NULL, 0, 0, NULL, NULL, NULL, '', 'working', n.body
  FROM workouts w
  JOIN workout_exercise_notes n ON n.workout_id = w.id
  JOIN exercises e ON e.id = n.exercise_id
  WHERE w.user_id = :userId AND w.finished_at IS NOT NULL AND w.started_at >= :since
    AND (:exercise::nullable(text) IS NULL OR e.name = :exercise::nullable(text))
    AND NOT EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = n.exercise_id)
)
ORDER BY "startedAt" DESC, "setId" IS NULL, "setId"
