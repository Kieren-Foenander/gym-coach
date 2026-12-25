SELECT mini_settings AS "miniSettings", mini_reviewed_week AS "miniReviewedWeek", mini_revision AS "miniRevision",
  mini_open_from AS "miniOpenFrom"
FROM users WHERE id = :userId
