-- Everyone handles their own feedback. The first account, whoever set the app up, handles everyone's.
SELECT id, CASE kind WHEN 'report' THEN 'report' ELSE 'error' END AS kind, tool, message, intent, count,
  first_seen AS "firstSeen", last_seen AS "lastSeen", resolution
FROM mcp_feedback
WHERE resolved_at IS NULL AND (user_id = :userId OR :userId = (SELECT id FROM users ORDER BY created_at, rowid LIMIT 1))
ORDER BY mcp_feedback.kind DESC, count DESC, last_seen DESC, id DESC LIMIT :limit
