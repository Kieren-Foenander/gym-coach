SELECT plan_day_id AS "planDayId" FROM workouts
WHERE user_id = :userId AND finished_at IS NOT NULL AND plan_day_id IS NOT NULL
ORDER BY started_at DESC, id DESC LIMIT 1
