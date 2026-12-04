-- 004_learning.sql: Role-based access + Multi-grade elastic textbook/item/card model + SRS state & idempotent review events

ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('parent', 'student'));

-- Configurable subjects (not hardcoded to 3 subjects)
CREATE TABLE learning_subjects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color_key TEXT NOT NULL DEFAULT 'chinese',
    icon_name TEXT NOT NULL DEFAULT 'book',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

INSERT INTO learning_subjects (id, name, color_key, icon_name, sort_order, created_at) VALUES
    ('chinese', '语文字词', 'chinese', 'book', 1, '2026-01-01T00:00:00Z'),
    ('poem', '古诗文', 'poem', 'book', 2, '2026-01-01T00:00:00Z'),
    ('english', '英语单词', 'english', 'book', 3, '2026-01-01T00:00:00Z'),
    ('extra', '课外拓展', 'extra', 'book', 4, '2026-01-01T00:00:00Z');

-- Draft textbooks / collections (supports Primary -> High School + Extracurricular)
CREATE TABLE learning_textbooks (
    id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL REFERENCES learning_subjects(id),
    stage TEXT NOT NULL DEFAULT 'junior' CHECK(stage IN ('primary', 'junior', 'senior', 'extra')),
    grade_label TEXT NOT NULL DEFAULT '',
    publisher TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    published_version INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'published', 'archived')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Elastic directory tree: textbook -> optional volume/unit -> lesson/group
CREATE TABLE learning_nodes (
    id TEXT PRIMARY KEY,
    textbook_id TEXT NOT NULL REFERENCES learning_textbooks(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES learning_nodes(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_learning_nodes_book ON learning_nodes(textbook_id, sort_order);

-- Content Items (1:N with Cards). Stable IDs survive typo edits.
CREATE TABLE learning_items (
    id TEXT PRIMARY KEY,
    textbook_id TEXT NOT NULL REFERENCES learning_textbooks(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES learning_nodes(id) ON DELETE CASCADE,
    template_type TEXT NOT NULL CHECK(template_type IN ('word', 'poem', 'english', 'qa')),
    business_key TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_learning_items_book ON learning_items(textbook_id, node_id, sort_order);

-- Derived Review Cards (1:N from Item). Independent SRS progress per card.
CREATE TABLE learning_cards (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
    textbook_id TEXT NOT NULL REFERENCES learning_textbooks(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES learning_nodes(id) ON DELETE CASCADE,
    card_type TEXT NOT NULL DEFAULT 'default',
    prompt_json TEXT NOT NULL,
    answer_json TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_learning_cards_book ON learning_cards(textbook_id, archived, sort_order);

-- Immutable published textbook snapshots for O(1) whole-book atomic download
CREATE TABLE learning_textbook_versions (
    textbook_id TEXT NOT NULL REFERENCES learning_textbooks(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    card_count INTEGER NOT NULL DEFAULT 0,
    content_json TEXT NOT NULL,
    published_by TEXT NOT NULL REFERENCES users(id),
    published_at TEXT NOT NULL,
    PRIMARY KEY(textbook_id, version)
);

-- Learner per-card SRS state (NO cascade delete to learning_cards so edits/archives never wipe progress)
CREATE TABLE learning_card_states (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    box INTEGER NOT NULL DEFAULT 0 CHECK(box >= 0 AND box <= 5),
    due_on TEXT NOT NULL DEFAULT '',
    last_reviewed_on TEXT NOT NULL DEFAULT '',
    first_learned_on TEXT NOT NULL DEFAULT '',
    last_rating TEXT NOT NULL DEFAULT '',
    state_version INTEGER NOT NULL DEFAULT 0,
    sync_seq INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(user_id, card_id)
);
CREATE INDEX idx_learning_states_user_seq ON learning_card_states(user_id, sync_seq);
CREATE INDEX idx_learning_states_user_due ON learning_card_states(user_id, due_on);

-- Idempotent per-event review log (checked BEFORE state_version optimistic lock)
CREATE TABLE learning_review_events (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    rating TEXT NOT NULL CHECK(rating IN ('forgot', 'fuzzy', 'good')),
    reviewed_on TEXT NOT NULL,
    base_state_version INTEGER NOT NULL,
    request_hash TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK(outcome IN ('applied', 'conflict_practice', 'archived')),
    result_state_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(user_id, event_id)
);
CREATE INDEX idx_learning_events_user_date ON learning_review_events(user_id, reviewed_on);

-- Learner preferences & scope synced across devices (iPad / Android Pad / Phone)
CREATE TABLE learning_user_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    stage_preset TEXT NOT NULL DEFAULT 'junior' CHECK(stage_preset IN ('primary', 'junior', 'senior')),
    daily_limit INTEGER NOT NULL DEFAULT 25,
    new_limit INTEGER NOT NULL DEFAULT 5,
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    enabled_textbooks_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
);
