SELECT id FROM workouts WHERE user_id = :userId AND finished_at IS NULL AND started_at > :since LIMIT 1
