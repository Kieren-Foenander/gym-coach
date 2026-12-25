UPDATE goals SET target = :target, target_day = :targetDay, direction = :direction, start_day = :startDay,
  created_at = :createdAt
WHERE id = :id
