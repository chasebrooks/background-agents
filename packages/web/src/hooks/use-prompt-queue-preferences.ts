import { useMemo, useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import {
  promptQueuePreferencesSchema,
  type PromptQueuePreferences,
} from "@open-inspect/shared/types/prompts";
import { useAuthSession } from "@/lib/auth-session";
import { browserApiJson } from "@/lib/browser-api-json";

const PROMPT_QUEUE_PREFERENCES_KEY = "/api/prompt-queue-preferences";

/** The signed-in user's batch mode setting; undefined until it loads. */
export function usePromptQueuePreferences() {
  const { data: session } = useAuthSession();
  const { data, error, mutate } = useSWR(session ? PROMPT_QUEUE_PREFERENCES_KEY : null, (path) =>
    browserApiJson(path, promptQueuePreferencesSchema, "Failed to load batch mode")
  );
  return { preferences: data, error, mutate };
}

export function setPromptQueuePreferences(
  input: PromptQueuePreferences
): Promise<PromptQueuePreferences> {
  return browserApiJson(
    PROMPT_QUEUE_PREFERENCES_KEY,
    promptQueuePreferencesSchema,
    "Failed to save batch mode",
    { method: "PUT", body: JSON.stringify(input) }
  );
}

/** The viewer's batch mode switch; it applies to prompts already queued. */
export interface BatchModeControl {
  enabled: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}

/** The batch mode switch for the signed-in user; undefined until the preference loads. */
export function useBatchModeControl(): BatchModeControl | undefined {
  const { preferences, mutate } = usePromptQueuePreferences();
  const [saving, setSaving] = useState(false);
  return useMemo(() => {
    if (!preferences) return undefined;
    return {
      enabled: preferences.batchMode,
      disabled: saving,
      onChange: (enabled: boolean) => {
        setSaving(true);
        void setPromptQueuePreferences({ batchMode: enabled })
          .then((saved) => mutate(saved, false))
          .catch((cause: unknown) =>
            toast.error(cause instanceof Error ? cause.message : "Failed to save batch mode")
          )
          .finally(() => setSaving(false));
      },
    };
  }, [mutate, preferences, saving]);
}
