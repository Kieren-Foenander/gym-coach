INSERT INTO workouts (user_id, plan_day_id, name, started_at, finished_at, notes)
VALUES (:userId, NULL, :name, :at, :at, :notes) RETURNING id
