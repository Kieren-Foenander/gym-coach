-- Which way a goal goes, "up" or "down". It was worked out from where the goal started, which is not known
-- until something is logged and changes with the log, so a goal could read as reached when it was not.
ALTER TABLE goals ADD COLUMN direction TEXT NOT NULL DEFAULT 'up';

-- Goals set before this column: a time goes down, a lift up, and a measurement toward its target from
-- where it was when the goal was set, or from the first one logged after.
UPDATE goals SET direction = 'down' WHERE metric = 'cardioTime';
UPDATE goals SET direction = 'down'
WHERE exercise_id IS NULL AND target < COALESCE(
  (SELECT m.value FROM body_measurements m
    WHERE m.user_id = goals.user_id AND m.kind = goals.metric AND m.measured_at <= goals.created_at
    ORDER BY m.measured_at DESC, m.id DESC LIMIT 1),
  (SELECT m.value FROM body_measurements m
    WHERE m.user_id = goals.user_id AND m.kind = goals.metric
    ORDER BY m.measured_at, m.id LIMIT 1));
