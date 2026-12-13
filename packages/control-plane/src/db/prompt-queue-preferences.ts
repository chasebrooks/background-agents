import type { PromptQueuePreferences } from "@open-inspect/shared/types/prompts";
import type { SqlDatabase } from "./sql-database";

/** Per-user prompt-queue preferences, read when a session dispatches its next turn. */
export class PromptQueuePreferenceStore {
  constructor(private readonly db: SqlDatabase) {}

  /** Missing preferences turn batch mode on. */
  async get(userId: string): Promise<PromptQueuePreferences> {
    const row = await this.db
      .prepare("SELECT batch_mode FROM prompt_queue_preferences WHERE user_id = ?")
      .bind(userId)
      .first<{ batch_mode: number }>();
    return { batchMode: row ? row.batch_mode === 1 : true };
  }

  async set(userId: string, input: PromptQueuePreferences): Promise<PromptQueuePreferences> {
    await this.db
      .prepare(
        `INSERT INTO prompt_queue_preferences (user_id, batch_mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET batch_mode = excluded.batch_mode, updated_at = excluded.updated_at`
      )
      .bind(userId, input.batchMode ? 1 : 0, Date.now())
      .run();
    return input;
  }
}
