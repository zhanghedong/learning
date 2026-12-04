-- 005_phase2.sql: Personal cards, card feedback, and idempotent family points & rewards ledger

CREATE TABLE learning_personal_cards (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    starred_card_id TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(user_id, id)
);

CREATE TABLE learning_feedback (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    textbook_id TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved', 'dismissed')),
    created_at TEXT NOT NULL,
    resolved_at TEXT NOT NULL DEFAULT '',
    resolved_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_learning_feedback_status ON learning_feedback(status, created_at DESC);

CREATE TABLE reward_catalog (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    icon_name TEXT NOT NULL DEFAULT 'gift',
    cost INTEGER NOT NULL CHECK(cost > 0),
    limit_label TEXT NOT NULL DEFAULT '随时可兑',
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT INTO reward_catalog (id, title, icon_name, cost, limit_label, active, sort_order, created_at, updated_at) VALUES
    ('rw_film', '看一集喜欢的纪录片 / 动画', 'film', 40, '每周限兑 2 次', 1, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
    ('rw_dessert', '周末自选一份甜点或奶茶', 'coffee', 60, '每周限兑 1 次', 1, 2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
    ('rw_time', '延长 30 分钟自由阅读 / 游戏时间', 'clock', 80, '每周限兑 1 次', 1, 3, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
    ('rw_gift', '兑换一个心愿小礼物（书/文具）', 'gift', 200, '随时可兑', 1, 4, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

CREATE TABLE reward_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_event_id TEXT NOT NULL,
    delta INTEGER NOT NULL,
    kind TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, source_event_id)
);
CREATE INDEX idx_reward_ledger_user ON reward_ledger(user_id, created_at DESC);

CREATE TABLE reward_redemptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reward_id TEXT NOT NULL,
    reward_title TEXT NOT NULL,
    cost INTEGER NOT NULL CHECK(cost > 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'fulfilled', 'rejected')),
    created_at TEXT NOT NULL,
    decided_at TEXT NOT NULL DEFAULT '',
    decided_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_reward_redemptions_status ON reward_redemptions(status, created_at DESC);
