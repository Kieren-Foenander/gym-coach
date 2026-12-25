SELECT day, metric, value FROM health_daily
WHERE user_id = :userId AND day >= :from AND day <= :to AND metric IN (SELECT value FROM json_each(:metrics::json('{"type":"array","items":{"type":"string"}}')))
