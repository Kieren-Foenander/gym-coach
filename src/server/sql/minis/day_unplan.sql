UPDATE mini_days SET next_nudge_at = NULL
WHERE user_id = :userId AND day = :day AND day >= (SELECT mini_open_from FROM users WHERE id = :userId)
  AND EXISTS (SELECT 1 FROM users WHERE id = :userId AND mini_write_token = :token)
