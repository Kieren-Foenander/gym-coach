-- Written in one batch with the plan and its days, which cannot pass their ids on: a new plan has the highest id.
INSERT INTO plan_exercises
  (plan_day_id, exercise_id, position, sets, rep_min, rep_max, target_weight, increment, rest_seconds, notes, auto_progress,
    superset_group)
VALUES (
  (SELECT id FROM plan_days WHERE plan_id = (SELECT MAX(id) FROM plans WHERE user_id = :userId) AND position = :dayPosition),
  :exerciseId, :position, :sets, :repMin, :repMax, :targetWeight, :increment, :restSeconds, :notes, :autoProgress, :superset)
