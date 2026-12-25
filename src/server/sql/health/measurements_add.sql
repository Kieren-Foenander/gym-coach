-- The times are read as REAL because Health's may have fractions of a millisecond.
INSERT OR IGNORE INTO body_measurements (user_id, kind, value, measured_at, health_id)
SELECT :userId, kind, value, measured_at, health_id
FROM :samples::rows(kind text not null, value real not null, measured_at real not null, health_id text not null)
RETURNING id
