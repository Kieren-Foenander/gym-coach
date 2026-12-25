SELECT h.activity, h.started_at AS "startedAt", h.ended_at AS "endedAt", h.energy_kcal AS "energyKcal",
  h.avg_heart_rate AS "avgHeartRate", w.name AS "loggedAs"
FROM health_workouts h LEFT JOIN workouts w ON w.id = h.workout_id
WHERE h.user_id = :userId AND h.started_at >= :since
ORDER BY h.started_at DESC LIMIT 200
