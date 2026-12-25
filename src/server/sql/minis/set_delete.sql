DELETE FROM mini_sets WHERE id = :id AND user_id = :userId RETURNING id
