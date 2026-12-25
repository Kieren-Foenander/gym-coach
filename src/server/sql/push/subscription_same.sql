-- Whether the browser is still this user's, with the same keys.
SELECT id FROM push_subscriptions WHERE id = :id AND user_id = :userId AND p256dh = :p256dh AND auth = :auth
