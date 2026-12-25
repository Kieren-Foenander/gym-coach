INSERT INTO workout_extras (workout_id, exercise_id, position)
VALUES (:workoutId, :exerciseId, (SELECT COALESCE(MAX(position), -1) + 1 FROM workout_extras WHERE workout_id = :workoutId))
ON CONFLICT (workout_id, exercise_id) DO NOTHING
