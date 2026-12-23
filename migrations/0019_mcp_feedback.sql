-- What AI apps report about the MCP server (src/server/feedback.ts): what they said with
-- send_feedback, and each tool call that failed. The same thing again adds to its count, and
-- opens it again if it had been resolved.
CREATE TABLE mcp_feedback (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('report', 'error')),
  -- The tool it is about, or empty when a report is not about one tool.
  tool TEXT NOT NULL,
  message TEXT NOT NULL,
  -- What the latest call was for, in the AI app's words. Empty when it did not say.
  intent TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  resolved_at INTEGER,
  -- How it was last dealt with. Kept when it opens again, to show the fix did not hold.
  resolution TEXT,
  UNIQUE (user_id, kind, tool, message)
);
