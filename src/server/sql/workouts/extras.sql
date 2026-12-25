SELECT x.exercise_id AS "exerciseId", e.name AS "exerciseName"
FROM workout_extras x JOIN exercises e ON e.id = x.exercise_id
WHERE x.workout_id = :workoutId ORDER BY x.position
