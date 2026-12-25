UPDATE mini_days SET targets = :targets, targets_revision = :revision
WHERE user_id = :userId AND day >= (SELECT mini_open_from FROM users WHERE id = :userId) AND targets_revision < :revision
  AND EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_write_token = :token)
