SELECT id, plan_day_id AS "planDayId", name, started_at AS "startedAt", finished_at AS "finishedAt", notes
FROM workouts WHERE id = :id AND user_id = :userId
