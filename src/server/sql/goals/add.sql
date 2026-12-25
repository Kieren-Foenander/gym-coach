INSERT INTO goals (user_id, metric, direction, exercise_id, distance, target, start_day, target_day, created_at)
VALUES (:userId, :metric, :direction, :exerciseId, :distance, :target, :startDay, :targetDay, :createdAt)
RETURNING id
