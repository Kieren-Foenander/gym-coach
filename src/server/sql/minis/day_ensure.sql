INSERT INTO mini_days (user_id, day, targets, targets_revision)
SELECT :userId, :day::text, :targets::text, :revision
WHERE EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_revision = :revision)
ON CONFLICT (user_id, day) DO UPDATE SET targets = excluded.targets, targets_revision = excluded.targets_revision
WHERE mini_days.targets_revision < excluded.targets_revision
  AND mini_days.day >= (SELECT mini_open_from FROM users WHERE id = :userId)
RETURNING day
