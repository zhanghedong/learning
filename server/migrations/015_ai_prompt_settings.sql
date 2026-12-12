ALTER TABLE ai_tutor_prompts RENAME TO ai_tutor_prompts_previous;

CREATE TABLE ai_tutor_prompts (
    mode TEXT PRIMARY KEY CHECK (mode IN ('socratic', 'explain', 'chat', 'tutor-continuity', 'tutor-summary', 'chat-summary')),
    prompt TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

INSERT INTO ai_tutor_prompts (mode, prompt, updated_by, updated_at)
SELECT mode, prompt, updated_by, updated_at FROM ai_tutor_prompts_previous;

DROP TABLE ai_tutor_prompts_previous;
