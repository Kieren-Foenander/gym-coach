SELECT a.id, a.exercise_id AS "exerciseId", e.name AS "exerciseName", a.workout_id AS "workoutId",
  CASE a.source WHEN 'rule' THEN 'rule' WHEN 'ai' THEN 'ai' ELSE 'user' END AS source,
  a.old_weight AS "oldWeight", a.new_weight AS "newWeight", a.reason, a.created_at AS "createdAt"
FROM adjustments a JOIN exercises e ON e.id = a.exercise_id
WHERE a.user_id = :userId AND (:workoutId::nullable(int) IS NULL OR a.workout_id = :workoutId::nullable(int))
ORDER BY a.created_at DESC, a.id DESC LIMIT :limit
