import { settingsProxy } from "@/lib/settings-proxy";

export const { GET, PUT } = settingsProxy(
  () => "/prompt-queue-preferences",
  "prompt queue preferences"
);
