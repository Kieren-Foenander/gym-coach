UPDATE mini_nudges SET status = 'skipped' WHERE id = :id AND user_id = :userId
  AND (status = 'sent' OR (status = 'done' AND NOT EXISTS (SELECT 1 FROM mini_sets WHERE nudge_id = :id AND user_id = :userId)))
RETURNING id
