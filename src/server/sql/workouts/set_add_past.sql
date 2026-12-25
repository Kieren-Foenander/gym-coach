-- Written in one batch with the workout, whose id is the highest there is.
INSERT INTO workout_sets
  (workout_id, exercise_id, set_number, weight, reps, rpe, duration_seconds, distance, note, set_type, created_at)
VALUES ((SELECT MAX(id) FROM workouts WHERE user_id = :userId), :exerciseId, :setNumber, :weight, :reps, :rpe,
  :durationSeconds, :distance, :note, :type, :createdAt)
