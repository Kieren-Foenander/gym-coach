-- Answered only when a set for it is in: a refused retry leaves the nudge as it was.
UPDATE mini_nudges SET status = 'done' WHERE id = :id::nullable(int) AND user_id = :userId
  AND EXISTS (SELECT 1 FROM mini_sets WHERE nudge_id = :id::nullable(int) AND user_id = :userId)
