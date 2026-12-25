INSERT INTO mini_days (user_id, day, targets, targets_revision)
SELECT :userId, :day::text, :targets::text, :revision::int
WHERE EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_write_token = :token) AND :day::text >= (SELECT mini_open_from FROM users WHERE id = :userId)
ON CONFLICT (user_id, day) DO NOTHING
