-- Every key the set was logged or answered under is kept, so a device trying any of them again is told it was taken back.
INSERT OR IGNORE INTO mini_removed_keys (user_id, client_key)
SELECT user_id, client_key FROM mini_sets WHERE id = :setId AND user_id = :userId AND client_key IS NOT NULL
UNION SELECT user_id, client_key FROM mini_set_keys WHERE set_id = :setId AND user_id = :userId
