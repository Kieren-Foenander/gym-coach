DELETE FROM food_entries WHERE id = :id AND user_id = :userId RETURNING id
