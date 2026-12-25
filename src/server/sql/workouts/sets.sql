SELECT s.id, s.exercise_id AS "exerciseId", e.name AS "exerciseName", s.plan_exercise_id AS "planExerciseId",
  s.set_number AS "setNumber", s.weight, s.reps, s.rpe, s.duration_seconds AS "durationSeconds", s.distance, s.note,
  s.set_type AS type
FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id
WHERE s.workout_id = :workoutId ORDER BY s.set_number, s.id
