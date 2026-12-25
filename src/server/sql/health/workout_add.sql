INSERT INTO health_workouts
  (user_id, health_id, workout_id, activity, started_at, ended_at, energy_kcal, avg_heart_rate)
VALUES (:userId, :healthId, :workoutId, :activity, :startedAt, :endedAt, :energyKcal, :avgHeartRate)
ON CONFLICT (user_id, health_id) DO NOTHING
