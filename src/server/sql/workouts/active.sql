SELECT id, plan_day_id AS "planDayId", name, started_at AS "startedAt", finished_at AS "finishedAt", notes
FROM workouts WHERE user_id = :userId AND finished_at IS NULL ORDER BY started_at DESC LIMIT 1
