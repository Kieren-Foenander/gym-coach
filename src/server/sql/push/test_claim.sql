UPDATE users SET push_tested_at = :now
WHERE id = :userId AND (push_tested_at IS NULL OR push_tested_at <= :lastBefore) RETURNING id
