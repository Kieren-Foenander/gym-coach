INSERT INTO adjustments (user_id, exercise_id, workout_id, source, old_weight, new_weight, reason, created_at)
SELECT :userId::text, :exerciseId::int, :workoutId, 'rule', :oldWeight::nullable(real), :newWeight::real, :reason::text, :createdAt::int
WHERE EXISTS (SELECT 1 FROM workouts WHERE id = :workoutId AND finished_at IS NULL)
