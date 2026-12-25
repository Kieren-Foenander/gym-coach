-- When Health recorded the session more than once (a watch, and an app copying it), the longest recording speaks for it.
SELECT energy_kcal AS "energyKcal", avg_heart_rate AS "avgHeartRate" FROM health_workouts
WHERE workout_id = :workoutId AND (energy_kcal IS NOT NULL OR avg_heart_rate IS NOT NULL)
ORDER BY ended_at - started_at DESC LIMIT 1
