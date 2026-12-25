UPDATE plan_exercises SET target_weight = :targetWeight, miss_streak = :missStreak
WHERE id = :id AND EXISTS (SELECT 1 FROM workouts WHERE id = :workoutId AND finished_at IS NULL)
