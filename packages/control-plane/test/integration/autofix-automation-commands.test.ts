import { TEST_MODELS } from "@open-inspect/shared/models";
import {
  GITHUB_COMMAND_EVENT_TYPE,
  buildGitHubCommandCondition,
  type TriggerCondition,
} from "@open-inspect/shared/triggers";
import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { listAutomationCommands } from "../../src/autofix/automation-command";
import { AutomationStore, type AutomationRow } from "../../src/db/automation-store";
import { cleanD1Tables } from "./cleanup";
import { seedActiveUser } from "./helpers";

const REPOSITORY = { repo_owner: "acme", repo_name: "widgets", repo_id: 99, base_branch: null };

describe("the GitHub command automations Autofix leaves comments to", () => {
  let store: AutomationStore;

  beforeEach(async () => {
    await cleanD1Tables();
    await seedActiveUser("user-1");
    store = new AutomationStore(env.DB);
  });

  async function commentAutomation(
    id: string,
    conditions: TriggerCondition[],
    overrides: Partial<AutomationRow> = {},
    repository = REPOSITORY
  ) {
    const now = Date.now();
    await store.create({
      id,
      owner_team_id: null,
      name: id,
      instructions: "Review the pull request.",
      trigger_type: "github_event",
      schedule_cron: null,
      schedule_once_at: null,
      schedule_tz: "UTC",
      harness: "opencode",
      model: TEST_MODELS.default,
      reasoning_effort: null,
      enabled: 1,
      next_run_at: null,
      consecutive_failures: 0,
      created_by: "user-1",
      user_id: "user-1",
      created_at: now,
      updated_at: now,
      deleted_at: null,
      event_type: GITHUB_COMMAND_EVENT_TYPE,
      trigger_config: JSON.stringify({ conditions }),
      trigger_auth_data: null,
      ...overrides,
    });
    await store.replaceRepositories(id, [repository]);
  }

  it("lists the commands of the repository's enabled command automations", async () => {
    await commentAutomation("review", [buildGitHubCommandCondition("/custom-review")]);
    await commentAutomation("disabled", [buildGitHubCommandCondition("/disabled")], { enabled: 0 });
    await commentAutomation(
      "elsewhere",
      [buildGitHubCommandCondition("/elsewhere")],
      {},
      {
        ...REPOSITORY,
        repo_name: "gadgets",
        repo_id: 100,
      }
    );
    await commentAutomation("comment-text", [
      { type: "text_match", operator: "contains", value: { pattern: "deploy" } },
    ]);

    expect(await listAutomationCommands(store, "Acme", "Widgets")).toEqual(["/custom-review"]);
    expect(await listAutomationCommands(store, "acme", "none")).toEqual([]);
  });
});
