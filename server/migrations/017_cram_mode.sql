-- 017_cram_mode.sql: Unit cram sessions + cross-exam card miss history for multi-device sync

CREATE TABLE IF NOT EXISTS learning_cram_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'archived')),
    filter_mode TEXT NOT NULL DEFAULT 'all' CHECK(filter_mode IN ('all', 'weak', 'history_miss')),
    shuffle INTEGER NOT NULL DEFAULT 0,
    node_ids_json TEXT NOT NULL DEFAULT '[]',
    total_cards INTEGER NOT NULL DEFAULT 0,
    round INTEGER NOT NULL DEFAULT 1,
    round_queue_json TEXT NOT NULL DEFAULT '[]',
    retry_queue_json TEXT NOT NULL DEFAULT '[]',
    mastered_ids_json TEXT NOT NULL DEFAULT '[]',
    miss_counts_json TEXT NOT NULL DEFAULT '{}',
    first_pass_count INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_cram_sessions_user_status ON learning_cram_sessions(user_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS learning_cram_card_history (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    total_sessions INTEGER NOT NULL DEFAULT 0,
    total_miss_count INTEGER NOT NULL DEFAULT 0,
    last_missed_at TEXT NOT NULL DEFAULT '',
    last_passed_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY(user_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_cram_history_user_miss ON learning_cram_card_history(user_id, total_miss_count DESC, last_missed_at DESC);
