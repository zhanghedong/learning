-- Add per-unit disable list and per-card "not yet learned" (deferred) list to user settings.
ALTER TABLE learning_user_settings
    ADD COLUMN disabled_nodes_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE learning_user_settings
    ADD COLUMN deferred_cards_json TEXT NOT NULL DEFAULT '[]';
