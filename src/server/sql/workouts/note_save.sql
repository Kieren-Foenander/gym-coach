INSERT INTO workout_exercise_notes (workout_id, exercise_id, body) VALUES (:workoutId, :exerciseId, :body)
ON CONFLICT (workout_id, exercise_id) DO UPDATE SET body = excluded.body
