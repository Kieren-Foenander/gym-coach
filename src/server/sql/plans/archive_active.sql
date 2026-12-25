UPDATE plans SET status = 'archived' WHERE user_id = :userId AND status = 'active'
