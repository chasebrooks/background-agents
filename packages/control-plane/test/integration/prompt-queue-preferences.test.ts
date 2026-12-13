import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { cleanD1Tables } from "./cleanup";
import { serviceFetch } from "./helpers";

const URL = "https://test.local/prompt-queue-preferences";
const CALLER = "11111111111111111111111111111111";

describe("prompt queue preferences", () => {
  beforeEach(cleanD1Tables);

  it("turns batch mode on when the user has no saved preference", async () => {
    const response = await serviceFetch(URL);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ batchMode: true });
  });

  it("round trips the authenticated user's batch mode", async () => {
    const response = await serviceFetch(URL, {
      method: "PUT",
      body: JSON.stringify({ batchMode: false }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ batchMode: false });
    await expect((await serviceFetch(URL)).json()).resolves.toEqual({ batchMode: false });

    const row = await env.DB.prepare(
      "SELECT batch_mode FROM prompt_queue_preferences WHERE user_id = ?"
    )
      .bind(CALLER)
      .first<{ batch_mode: number }>();
    expect(row?.batch_mode).toBe(0);
  });

  it("rejects malformed preferences", async () => {
    for (const body of [{}, { batchMode: "no" }, { batchMode: true, extra: 1 }]) {
      const response = await serviceFetch(URL, { method: "PUT", body: JSON.stringify(body) });
      expect(response.status).toBe(400);
    }
  });
});
