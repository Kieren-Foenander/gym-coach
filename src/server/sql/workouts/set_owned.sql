SELECT s.id, w.finished_at AS "finishedAt" FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
WHERE s.id = :id AND w.user_id = :userId
