SELECT exercise, sent_at AS "sentAt" FROM mini_nudges WHERE user_id = :userId ORDER BY sent_at DESC, id DESC LIMIT 1
