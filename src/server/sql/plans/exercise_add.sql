INSERT INTO plan_exercises
  (plan_day_id, exercise_id, position, sets, rep_min, rep_max, target_weight, increment, rest_seconds, notes, auto_progress,
    superset_group)
VALUES (:planDayId, :exerciseId, :position, :sets, :repMin, :repMax, :targetWeight, :increment, :restSeconds, :notes,
  :autoProgress, :superset)
RETURNING id
