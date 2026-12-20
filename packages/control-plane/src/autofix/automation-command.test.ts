import { buildGitHubCommandCondition, type TriggerCondition } from "@open-inspect/shared/triggers";
import { describe, expect, it, vi } from "vitest";
import { listAutomationCommands, opensWithCommand } from "./automation-command";

function automation(conditions: TriggerCondition[] | string | null) {
  return {
    trigger_type: "github_event",
    event_type: "issue_comment.created",
    trigger_config:
      conditions === null || typeof conditions === "string"
        ? conditions
        : JSON.stringify({ conditions }),
  };
}

describe("opensWithCommand", () => {
  const commands = ["/custom-review", "/triage"];

  it.each(["/custom-review", "/custom-review focus on auth", "\n  /triage\nand the rest"])(
    "is true for %j",
    (body) => {
      expect(opensWithCommand(body, commands)).toBe(true);
    }
  );

  it.each([
    "/custom-reviewer",
    "/Custom-Review",
    "please run /custom-review",
    "Handle the null case.\n/custom-review",
    "",
  ])("is false for %j", (body) => {
    expect(opensWithCommand(body, commands)).toBe(false);
  });

  it("is false when the repository has no command", () => {
    expect(opensWithCommand("/custom-review", [])).toBe(false);
  });
});

describe("listAutomationCommands", () => {
  it("reads the command of each command automation on the repository", async () => {
    const source = {
      getAutomationsForEvent: vi.fn(async () => [
        automation([buildGitHubCommandCondition("/custom-review")]),
        automation([
          { type: "comment_target", operator: "eq", value: "pull_request" },
          buildGitHubCommandCondition("/triage"),
        ]),
      ]),
    };

    await expect(listAutomationCommands(source, "acme", "widgets")).resolves.toEqual([
      "/custom-review",
      "/triage",
    ]);
    expect(source.getAutomationsForEvent).toHaveBeenCalledWith(
      "acme",
      "widgets",
      "github_event",
      "issue_comment.created"
    );
  });

  it("leaves out comment automations with no command, and ones whose trigger cannot be read", async () => {
    const source = {
      getAutomationsForEvent: vi.fn(async () => [
        automation([{ type: "text_match", operator: "contains", value: { pattern: "deploy" } }]),
        automation([]),
        automation(null),
        automation("{not json"),
      ]),
    };

    await expect(listAutomationCommands(source, "acme", "widgets")).resolves.toEqual([]);
  });
});
