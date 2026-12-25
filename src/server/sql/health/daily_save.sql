INSERT INTO health_daily :readings::rows(user_id text not null, day text not null, metric text not null, value real not null)
ON CONFLICT (user_id, day, metric) DO UPDATE SET value = excluded.value
