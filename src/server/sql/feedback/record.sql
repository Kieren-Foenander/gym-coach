INSERT INTO mcp_feedback (user_id, kind, tool, message, intent, first_seen, last_seen)
VALUES (:userId, :kind, :tool, :message, :intent, :now, :now)
ON CONFLICT (user_id, kind, tool, message) DO UPDATE SET
  count = count + 1, intent = excluded.intent, last_seen = excluded.last_seen, resolved_at = NULL
