-- Goals are null unless they are what changes, so an account that never chose any keeps following the default.
UPDATE users SET display_name = :displayName, unit = :unit, goal = :goal, training_context = :trainingContext,
  calorie_target = :calorieTarget, protein_target = :proteinTarget,
  streak_goals = COALESCE(:streakGoals::nullable(text), streak_goals)
WHERE id = :id
