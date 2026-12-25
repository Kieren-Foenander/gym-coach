UPDATE plan_exercises SET sets = :sets, rep_min = :repMin, rep_max = :repMax, target_weight = :targetWeight,
  increment = :increment, rest_seconds = :restSeconds, notes = :notes, auto_progress = :autoProgress,
  miss_streak = :missStreak
WHERE id = :id
