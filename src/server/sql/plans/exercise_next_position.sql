SELECT COALESCE(MAX(position), -1) + 1 AS next FROM plan_exercises WHERE plan_day_id = :planDayId
