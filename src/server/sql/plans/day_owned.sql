SELECT d.id, d.name, d.plan_id AS "planId" FROM plan_days d JOIN plans p ON p.id = d.plan_id
WHERE d.id = :id AND p.user_id = :userId
