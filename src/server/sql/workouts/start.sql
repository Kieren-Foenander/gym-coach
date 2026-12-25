INSERT INTO workouts (user_id, plan_day_id, name, started_at)
VALUES (:userId, :planDayId, :name, :startedAt) RETURNING id
