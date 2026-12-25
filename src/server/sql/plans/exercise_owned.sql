SELECT pe.id, pe.plan_day_id AS "planDayId", pe.exercise_id AS "exerciseId", e.name AS "exerciseName",
  e.muscle_group AS "muscleGroup", pe.position, pe.sets, pe.rep_min AS "repMin", pe.rep_max AS "repMax",
  pe.target_weight AS "targetWeight", pe.increment, pe.rest_seconds AS "restSeconds", pe.notes,
  pe.auto_progress = 1 AS "autoProgress", pe.miss_streak AS "missStreak", pe.superset_group AS superset
FROM plan_exercises pe
JOIN plan_days d ON d.id = pe.plan_day_id
JOIN plans p ON p.id = d.plan_id
JOIN exercises e ON e.id = pe.exercise_id
WHERE pe.id = :id AND p.user_id = :userId
