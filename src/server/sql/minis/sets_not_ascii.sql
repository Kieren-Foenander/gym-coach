SELECT id, exercise, exercise_key AS "exerciseKey" FROM mini_sets WHERE user_id = :userId AND exercise GLOB '*[^ -~]*'
