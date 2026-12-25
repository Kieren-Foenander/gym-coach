-- Written in one batch with the plan, which cannot pass its id on: a new row has the highest id.
INSERT INTO plan_days (plan_id, position, name)
VALUES ((SELECT MAX(id) FROM plans WHERE user_id = :userId), :position, :name)
