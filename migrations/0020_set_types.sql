-- What a logged set was: 'warmup', 'working', 'drop' or 'failure' (src/domain/sets.ts). Every set logged
-- before this counts as a working set, which is how it was treated.
ALTER TABLE workout_sets ADD COLUMN set_type TEXT NOT NULL DEFAULT 'working';
