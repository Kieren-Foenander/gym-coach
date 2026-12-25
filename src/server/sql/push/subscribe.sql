INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, origin, created_at)
VALUES (:userId, :endpoint, :p256dh, :auth, :origin, :createdAt)
ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
  origin = excluded.origin
