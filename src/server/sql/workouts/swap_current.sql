SELECT exercise_id AS "exerciseId" FROM workout_swaps
WHERE workout_id = :workoutId AND plan_exercise_id = :planExerciseId
