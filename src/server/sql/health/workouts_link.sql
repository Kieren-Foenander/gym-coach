-- A workout an Apple Watch recorded during this one, brought in before this one was finished.
UPDATE health_workouts SET workout_id = :workoutId
WHERE user_id = :userId AND workout_id IS NULL AND started_at < :finishedAt AND ended_at > :startedAt
  AND EXISTS (SELECT 1 FROM workouts WHERE id = :workoutId AND finished_at IS NULL)
