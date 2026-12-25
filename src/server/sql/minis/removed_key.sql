SELECT client_key AS "clientKey" FROM mini_removed_keys
WHERE user_id = :userId AND client_key = :clientKey::nullable(text)
