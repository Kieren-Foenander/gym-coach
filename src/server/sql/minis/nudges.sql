-- A nudge is done when a set answers it, whatever was last written to its status.
SELECT n.id, n.day, n.exercise, CASE n.unit WHEN 'seconds' THEN 'seconds' ELSE 'reps' END AS unit, n.amount, n.sent_at AS "sentAt",
  CASE WHEN EXISTS (SELECT 1 FROM mini_sets s WHERE s.nudge_id = n.id) THEN 'done'
    WHEN n.status = 'skipped' THEN 'skipped' ELSE 'sent' END AS status
FROM mini_nudges n
WHERE n.user_id = :userId AND n.day >= :from AND n.day <= :to ORDER BY n.sent_at, n.id
