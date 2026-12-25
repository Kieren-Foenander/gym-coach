SELECT id, name, description, CASE source WHEN 'ai' THEN 'ai' ELSE 'user' END AS source, created_at AS "createdAt" FROM plans
WHERE user_id = :userId AND status = 'active' ORDER BY id DESC LIMIT 1
