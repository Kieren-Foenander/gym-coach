SELECT day, targets, next_nudge_at AS "nextNudgeAt", targets_revision AS "targetsRevision" FROM mini_days
WHERE user_id = :userId AND day >= :from AND day <= :to
