-- The key answers to whichever set it was given: the new one, or the nudge's answer already in.
INSERT OR IGNORE INTO mini_set_keys (user_id, client_key, set_id)
SELECT :userId, COALESCE(:clientKey::nullable(text), ''), id FROM mini_sets
WHERE :clientKey::nullable(text) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mini_removed_keys WHERE user_id = :userId AND client_key = :clientKey::nullable(text)) AND user_id = :userId
  AND (client_key = :clientKey::nullable(text) OR nudge_id = :nudgeId::nullable(int))
LIMIT 1
