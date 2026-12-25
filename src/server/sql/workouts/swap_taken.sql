SELECT plan_exercise_id AS "planExerciseId" FROM workout_swaps
WHERE workout_id = :workoutId AND exercise_id = :exerciseId AND plan_exercise_id != :planExerciseId
LIMIT 1
