-- The workout in the log that overlaps this span the most. One nobody finished lasts :unfinishedSpan.
-- The times are REAL because Health's may have fractions of a millisecond.
SELECT id FROM (
  SELECT id, started_at, COALESCE(finished_at, started_at + :unfinishedSpan) AS ended_at
  FROM workouts WHERE user_id = :userId AND started_at < :endedAt::real
)
WHERE ended_at > :startedAt::real
ORDER BY MIN(ended_at, :endedAt::real) - MAX(started_at, :startedAt::real) DESC LIMIT 1
