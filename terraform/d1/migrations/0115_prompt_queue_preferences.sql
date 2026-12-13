-- Per-user prompt-queue preferences. batch_mode: deliver the queued prompts that can share a turn
-- together when the agent finishes one. No row means on.
CREATE TABLE prompt_queue_preferences (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  batch_mode INTEGER NOT NULL CHECK (batch_mode IN (0, 1)),
  updated_at INTEGER NOT NULL
);
