UPDATE workouts SET finished_at = :finishedAt WHERE id = :id AND finished_at IS NULL
