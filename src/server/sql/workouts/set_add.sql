INSERT INTO workout_sets
  (workout_id, exercise_id, plan_exercise_id, set_number, weight, reps, rpe, duration_seconds, distance, note, set_type,
    client_key, created_at)
VALUES (:workoutId, :exerciseId, :planExerciseId,
  (SELECT COALESCE(MAX(set_number), 0) + 1 FROM workout_sets WHERE workout_id = :workoutId AND exercise_id = :exerciseId),
  :weight, :reps, :rpe, :durationSeconds, :distance, :note, :type, :clientKey, :createdAt)
RETURNING id
