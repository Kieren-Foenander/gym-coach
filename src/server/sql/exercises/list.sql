SELECT e.id, e.name, e.muscle_group AS "muscleGroup", MAX(w.started_at) AS "lastPerformedAt"
FROM exercises e
LEFT JOIN workout_sets s ON s.exercise_id = e.id
LEFT JOIN workouts w ON w.id = s.workout_id
WHERE e.user_id = :userId
GROUP BY e.id ORDER BY e.name
