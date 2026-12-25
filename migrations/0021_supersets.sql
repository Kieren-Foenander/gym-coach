-- Which superset of its day a planned exercise belongs to: exercises next to each other with the same
-- number are done back to back and share a rest (src/domain/supersets.ts). Null for one done on its own,
-- which is every exercise planned before this.
ALTER TABLE plan_exercises ADD COLUMN superset_group INTEGER;
