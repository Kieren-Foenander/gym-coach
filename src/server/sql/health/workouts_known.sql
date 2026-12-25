SELECT health_id AS "healthId" FROM health_workouts
WHERE user_id = :userId AND health_id IN (SELECT value FROM json_each(:healthIds::json('{"type":"array","items":{"type":"string"}}')))
