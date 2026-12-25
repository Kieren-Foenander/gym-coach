INSERT INTO exercises (user_id, name, muscle_group) VALUES (:userId, :name, :muscleGroup)
ON CONFLICT (user_id, name) DO UPDATE SET
  muscle_group = CASE WHEN excluded.muscle_group != '' THEN excluded.muscle_group ELSE muscle_group END
RETURNING id
