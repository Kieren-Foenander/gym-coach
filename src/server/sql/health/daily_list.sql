SELECT day, metric, value FROM health_daily WHERE user_id = :userId AND day >= :since ORDER BY day, metric
