SELECT id, kind, value, measured_at AS "measuredAt" FROM body_measurements
WHERE user_id = :userId ORDER BY measured_at DESC, id DESC LIMIT :limit
