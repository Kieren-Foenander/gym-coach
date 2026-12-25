SELECT ws.plan_exercise_id AS "planExerciseId", ws.exercise_id AS "exerciseId", e.name AS "exerciseName"
FROM workout_swaps ws JOIN exercises e ON e.id = ws.exercise_id WHERE ws.workout_id = :workoutId
