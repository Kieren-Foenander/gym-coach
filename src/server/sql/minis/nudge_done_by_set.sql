-- Only while the set is still there: one taken back since leaves its nudge open to answer or skip.
UPDATE mini_nudges SET status = 'done' WHERE id = :id AND user_id = :userId
  AND EXISTS (SELECT 1 FROM mini_sets WHERE id = :setId AND user_id = :userId)
