-- Add in-app family wish goal (title & target points) to synced user settings.
ALTER TABLE learning_user_settings
    ADD COLUMN wish_title TEXT NOT NULL DEFAULT '';
ALTER TABLE learning_user_settings
    ADD COLUMN wish_cost INTEGER NOT NULL DEFAULT 0;
