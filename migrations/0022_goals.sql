-- Goals with a target and a date (src/domain/goals.ts). Only what the user set is kept: where a goal
-- started and how far it has come are read from the logged workouts and measurements each time.
CREATE TABLE goals (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  metric TEXT NOT NULL,
  -- For a goal on an exercise.
  exercise_id INTEGER REFERENCES exercises (id) ON DELETE CASCADE,
  -- For a cardio time: the distance it is over, in km for kg users and miles for lb users.
  distance REAL,
  -- In the metric's own unit: the weight unit, a percentage, cm or inches, or seconds.
  target REAL NOT NULL,
  -- Calendar days on the user's device, as YYYY-MM-DD.
  start_day TEXT NOT NULL,
  target_day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX goals_user ON goals (user_id);
