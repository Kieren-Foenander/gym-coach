-- Only if it is still the one that was sent to.
DELETE FROM push_subscriptions WHERE id = :id AND user_id = :userId AND p256dh = :p256dh AND auth = :auth
