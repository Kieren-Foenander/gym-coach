DELETE FROM body_measurements
WHERE user_id = :userId AND health_id IS NOT NULL AND health_id IN (SELECT value FROM json_each(:healthIds::json('{"type":"array","items":{"type":"string"}}')))
