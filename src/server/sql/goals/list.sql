SELECT g.id, g.metric, g.direction, g.exercise_id AS "exerciseId", e.name AS "exerciseName", g.distance, g.target,
  g.start_day AS "startDay", g.target_day AS "targetDay", g.created_at AS "createdAt"
FROM goals g LEFT JOIN exercises e ON e.id = g.exercise_id
WHERE g.user_id = :userId ORDER BY g.target_day, g.id
