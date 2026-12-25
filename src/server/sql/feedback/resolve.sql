-- Everyone handles their own feedback. The first account, whoever set the app up, handles everyone's.
UPDATE mcp_feedback SET resolved_at = :now, resolution = :resolution
WHERE resolved_at IS NULL AND id IN (SELECT value FROM json_each(:ids::json('{"type":"array","items":{"type":"integer"}}')))
  AND (user_id = :userId OR :userId = (SELECT id FROM users ORDER BY created_at, rowid LIMIT 1))
RETURNING id
