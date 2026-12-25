SELECT value, measured_at AS date FROM body_measurements
WHERE user_id = :userId AND kind = :kind ORDER BY measured_at, id
