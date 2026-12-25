SELECT id, endpoint, p256dh, auth, origin FROM push_subscriptions WHERE user_id = :userId ORDER BY id
