SELECT u.id, u.mini_settings AS "miniSettings" FROM users u
WHERE u.id IS NOT NULL AND u.mini_settings != '' AND EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = u.id)
