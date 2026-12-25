DELETE FROM health_daily WHERE user_id = :userId
  AND (day, metric) IN (SELECT day, metric FROM :readings::rows(day text not null, metric text not null))
