DELETE FROM workout_sets WHERE workout_id IN (SELECT value FROM json_each(:workoutIds::json('{"type":"array","items":{"type":"integer"}}')))
