"use client";

import { useId } from "react";
import { ClockIcon, XIcon } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import type { BatchModeControl } from "@/hooks/use-prompt-queue-preferences";
import type { PromptQueueItem } from "@open-inspect/shared/types/server-messages";
import type { SessionCapabilities } from "@/lib/session-capabilities";

const BATCH_MODE_DESCRIPTION =
  "Applies to all your sessions. When the agent finishes a turn, your queued prompts with the same model run together as one turn, and in sessions you own so does queued feedback on the same pull request.";

export function QueuedPromptStack({
  promptQueue,
  cancellingPromptIds,
  onRemove,
  capabilities,
  batchMode,
}: {
  promptQueue: PromptQueueItem[];
  cancellingPromptIds: ReadonlySet<string>;
  onRemove: (messageId: string) => void;
  capabilities: SessionCapabilities;
  batchMode?: BatchModeControl;
}) {
  const batchSwitchId = useId();
  const pendingPrompts = promptQueue.filter((item) => item.status === "pending");
  if (pendingPrompts.length === 0) return null;

  return (
    <section aria-label="Queued prompts" className="mx-auto w-full min-w-0 max-w-4xl px-4 pt-3">
      <div className="max-h-48 overflow-y-auto rounded-t-xl border border-b-0 border-border bg-card/95 px-3 pb-3 pt-2 shadow-[0_-8px_30px_-22px_rgba(0,0,0,0.45)] backdrop-blur-xs">
        <header className="flex items-center justify-between gap-2 pb-1 text-xs text-muted-foreground">
          <span>Queued ({pendingPrompts.length})</span>
          {batchMode && (
            <span className="flex items-center gap-1.5" title={BATCH_MODE_DESCRIPTION}>
              <label htmlFor={batchSwitchId}>Batch mode</label>
              <Switch
                id={batchSwitchId}
                checked={batchMode.enabled}
                disabled={batchMode.disabled}
                onCheckedChange={batchMode.onChange}
                aria-describedby={`${batchSwitchId}-description`}
              />
              <span id={`${batchSwitchId}-description`} className="sr-only">
                {BATCH_MODE_DESCRIPTION}
              </span>
            </span>
          )}
        </header>
        <ol className="divide-y divide-border-muted">
          {pendingPrompts.map((prompt) => (
            <li
              key={prompt.messageId}
              className="flex min-w-0 items-start gap-2 py-2.5 first:pt-1.5"
            >
              <ClockIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/70" />
              <p className="min-w-0 flex-1 whitespace-pre-wrap wrap-break-word text-sm text-secondary-foreground">
                {prompt.content}
              </p>
              {capabilities.lifecycle && (
                <button
                  type="button"
                  onClick={() => onRemove(prompt.messageId)}
                  disabled={cancellingPromptIds.has(prompt.messageId)}
                  className="shrink-0 rounded p-1 text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-50"
                  aria-label={`Remove queued prompt: ${prompt.content}`}
                  title="Remove queued prompt"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
