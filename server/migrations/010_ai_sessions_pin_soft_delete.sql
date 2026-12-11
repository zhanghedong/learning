ALTER TABLE ai_sessions ADD COLUMN pinned_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_sessions ADD COLUMN deleted_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_ai_sessions_user_active ON ai_sessions(user_id, deleted_at, pinned_at DESC, updated_at DESC);
