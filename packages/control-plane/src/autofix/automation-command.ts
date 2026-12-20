import { GITHUB_COMMAND_EVENT_TYPE, getGitHubCommand } from "@open-inspect/shared/triggers";
import { parseAutomationTriggerFields, type AutomationRow } from "../db/automation-store";

type CommandAutomation = Pick<AutomationRow, "trigger_type" | "trigger_config" | "event_type">;

/** Where a repository's enabled automations for an event are read from: the automation store. */
export interface CommandAutomationSource {
  getAutomationsForEvent(
    repoOwner: string,
    repoName: string,
    triggerType: string,
    eventType: string
  ): Promise<CommandAutomation[]>;
}

/** The commands of a repository's enabled GitHub command automations, such as `/custom-review`. */
export async function listAutomationCommands(
  source: CommandAutomationSource,
  repoOwner: string,
  repoName: string
): Promise<string[]> {
  const automations = await source.getAutomationsForEvent(
    repoOwner,
    repoName,
    "github_event",
    GITHUB_COMMAND_EVENT_TYPE
  );
  return automations.map(commandOf).filter((command) => command !== null);
}

function commandOf(automation: CommandAutomation): string | null {
  try {
    const conditions = parseAutomationTriggerFields(automation).triggerConfig?.conditions ?? [];
    return getGitHubCommand(automation.event_type, conditions);
  } catch {
    return null;
  }
}

/**
 * Whether a comment opens with one of `commands`, ending at a word break as the automation's own
 * condition requires. Such a comment is addressed to the automation and is not feedback.
 */
export function opensWithCommand(body: string, commands: readonly string[]): boolean {
  const text = body.trimStart();
  return commands.some(
    (command) => text.startsWith(command) && !/\S/.test(text.charAt(command.length))
  );
}
