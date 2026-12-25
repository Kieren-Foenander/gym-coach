INSERT INTO workout_swaps (workout_id, plan_exercise_id, exercise_id)
VALUES (:workoutId, :planExerciseId, :exerciseId)
ON CONFLICT (workout_id, plan_exercise_id) DO UPDATE SET exercise_id = excluded.exercise_id
