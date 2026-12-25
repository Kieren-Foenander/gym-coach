UPDATE food_entries SET description = :description, calories = :calories, protein = :protein, carbs = :carbs, fat = :fat
WHERE id = :id AND user_id = :userId
RETURNING id, day, description, calories, protein, carbs, fat, CASE source WHEN 'ai' THEN 'ai' ELSE 'user' END AS source,
  created_at AS "createdAt"
