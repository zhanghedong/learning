CREATE TABLE ai_routing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    tutor TEXT NOT NULL CHECK (tutor IN ('mac_mini', 'server_first')),
    chat TEXT NOT NULL CHECK (chat IN ('mac_mini', 'server_first')),
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT INTO ai_routing(id, tutor, chat) VALUES (1, 'mac_mini', 'mac_mini');
