CREATE TABLE ai_chat_summaries (
    session_id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE,
    through_message_id TEXT NOT NULL REFERENCES ai_messages(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_ai_messages_session_user_status ON ai_messages(session_id, user_id, status);

CREATE TRIGGER clear_ai_chat_summary_after_session_delete
AFTER UPDATE OF deleted_at ON ai_sessions
WHEN NEW.deleted_at != 0
BEGIN
    DELETE FROM ai_chat_summaries WHERE session_id = NEW.id;
END;
