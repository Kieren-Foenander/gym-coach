UPDATE mini_nudges SET status = 'sent' WHERE id = :id::nullable(int) AND user_id = :userId
