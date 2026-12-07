-- Add per-card authentic study duration (milliseconds) to review event log.
ALTER TABLE learning_review_events
    ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0;
