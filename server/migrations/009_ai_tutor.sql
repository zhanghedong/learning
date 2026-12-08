CREATE TABLE ai_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'socratic',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_ai_sessions_user_updated ON ai_sessions(user_id, updated_at DESC);

CREATE TABLE ai_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    images_json TEXT NOT NULL DEFAULT '[]',
    attachments_json TEXT NOT NULL DEFAULT '[]',
    mode TEXT NOT NULL DEFAULT 'socratic',
    engine_used TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'completed',
    feedback INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX idx_ai_messages_session_created ON ai_messages(session_id, created_at ASC);

CREATE TABLE ai_task_runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_message_id TEXT NOT NULL,
    assistant_message_id TEXT NOT NULL DEFAULT '',
    requested_engine TEXT NOT NULL DEFAULT 'auto',
    engine_used TEXT NOT NULL DEFAULT '',
    worker_id TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'socratic',
    status TEXT NOT NULL,
    error_code TEXT NOT NULL DEFAULT '',
    ttft_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_ai_task_runs_engine_created ON ai_task_runs(engine_used, created_at DESC);
