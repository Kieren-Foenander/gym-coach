SELECT id, password_hash AS "passwordHash" FROM users WHERE email = :email AND id IS NOT NULL
