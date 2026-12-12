CREATE TABLE ai_tutor_prompts (
    mode TEXT PRIMARY KEY CHECK (mode IN ('socratic', 'explain')),
    prompt TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
