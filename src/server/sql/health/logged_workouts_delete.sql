DELETE FROM workouts WHERE user_id = :userId AND id IN (SELECT value FROM json_each(:ids::json('{"type":"array","items":{"type":"integer"}}')))
