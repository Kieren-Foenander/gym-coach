SELECT pe.id, pe.exercise_id AS "exerciseId", e.muscle_group AS "muscleGroup"
FROM plan_exercises pe JOIN exercises e ON e.id = pe.exercise_id
WHERE pe.plan_day_id = :planDayId::nullable(int)
