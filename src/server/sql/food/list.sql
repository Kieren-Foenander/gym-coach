SELECT id, day, description, calories, protein, carbs, fat, CASE source WHEN 'ai' THEN 'ai' ELSE 'user' END AS source,
  created_at AS "createdAt"
FROM food_entries
WHERE user_id = :userId AND day >= :from AND day <= :to
ORDER BY day, food_entries.created_at, id
