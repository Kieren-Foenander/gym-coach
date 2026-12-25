-- The workouts in the log that were made from these Health workouts, not logged in the app.
SELECT w.id FROM health_workouts h JOIN workouts w ON w.id = h.workout_id
WHERE h.user_id = :userId AND w.source = 'health' AND h.health_id IN (SELECT value FROM json_each(:healthIds::json('{"type":"array","items":{"type":"string"}}')))
