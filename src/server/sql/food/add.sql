INSERT INTO food_entries (user_id, day, description, calories, protein, carbs, fat, source, created_at)
VALUES (:userId, :day, :description, :calories, :protein, :carbs, :fat, :source, :createdAt)
RETURNING id, day, description, calories, protein, carbs, fat, CASE source WHEN 'ai' THEN 'ai' ELSE 'user' END AS source,
  created_at AS "createdAt"
