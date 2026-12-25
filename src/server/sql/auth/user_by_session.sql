SELECT u.id, u.email, u.display_name AS "displayName", CASE u.unit WHEN 'lb' THEN 'lb' ELSE 'kg' END AS unit, u.goal,
  u.training_context AS "trainingContext", u.calorie_target AS "calorieTarget", u.protein_target AS "proteinTarget",
  u.streak_goals AS "streakGoals"
FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.token_hash = :tokenHash AND s.expires_at > :now
