SELECT id, day, exercise, CASE unit WHEN 'seconds' THEN 'seconds' ELSE 'reps' END AS unit FROM mini_nudges
WHERE id = :id AND user_id = :userId
