INSERT INTO workouts (user_id, plan_day_id, name, started_at, finished_at, notes, source)
VALUES (:userId, NULL, :name, :startedAt, :finishedAt, 'From Apple Health', 'health')
RETURNING id
