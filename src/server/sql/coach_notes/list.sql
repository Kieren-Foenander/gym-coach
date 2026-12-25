SELECT id, body, created_at AS "createdAt" FROM coach_notes
WHERE user_id = :userId ORDER BY created_at DESC, id DESC LIMIT :limit
