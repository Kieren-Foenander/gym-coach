SELECT id FROM workouts w WHERE w.id IN (SELECT value FROM json_each(:ids::json('{"type":"array","items":{"type":"integer"}}')))
  AND NOT EXISTS (SELECT 1 FROM health_workouts h WHERE h.workout_id = w.id)
