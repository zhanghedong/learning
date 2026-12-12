CREATE TABLE ai_model_routes (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    plans TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(plans)),
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ai_model_routes(id) VALUES (1);
