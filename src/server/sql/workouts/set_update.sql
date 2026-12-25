UPDATE workout_sets SET weight = :weight, reps = :reps, rpe = :rpe, duration_seconds = :durationSeconds,
  distance = :distance, note = :note, set_type = COALESCE(:type::nullable(text), set_type)
WHERE id = :id
