UPDATE users SET mini_settings = :settings, mini_revision = :revision, mini_write_token = :token,
  mini_reviewed_week = COALESCE(:reviewedWeek::nullable(text), mini_reviewed_week),
  mini_open_from = MAX(mini_open_from, :todayBefore::text, :todayAfter::text)
WHERE id = :userId AND mini_revision = :readRevision
RETURNING mini_revision AS revision
