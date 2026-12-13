import { Hono } from "hono";
import { promptQueuePreferencesSchema } from "@open-inspect/shared/types/prompts";
import { PromptQueuePreferenceStore } from "../db/prompt-queue-preferences";
import { admit, dispatch } from "../routing/admit";
import type { ControlPlaneHonoEnv } from "../routing/hono-env";
import type { Env } from "../types";
import { parseBody } from "./body";
import {
  ACTIVE_SELF,
  activeSelf,
  json,
  SCM_AGNOSTIC_HUMAN_USER_ROUTE,
  type UserRouteContext,
} from "./shared";

async function handleGetPromptQueuePreferences(
  _request: Request,
  _env: Env,
  _params: object,
  ctx: UserRouteContext
): Promise<Response> {
  return json(await new PromptQueuePreferenceStore(ctx.db).get(ctx.principal.userId));
}

/** Applies from the next turn a session dispatches, including to prompts already queued. */
async function handleSetPromptQueuePreferences(
  request: Request,
  _env: Env,
  _params: object,
  ctx: UserRouteContext
): Promise<Response> {
  const body = await parseBody(
    request,
    promptQueuePreferencesSchema,
    "Invalid prompt queue preferences"
  );
  if (body instanceof Response) return body;
  return json(await new PromptQueuePreferenceStore(ctx.db).set(ctx.principal.userId, body));
}

export const promptQueuePreferenceRoutes = new Hono<ControlPlaneHonoEnv>();

promptQueuePreferenceRoutes.get(
  "/prompt-queue-preferences",
  admit({
    ...SCM_AGNOSTIC_HUMAN_USER_ROUTE,
    authorization: ACTIVE_SELF,
    cacheControl: "private, no-store",
  }),
  (c) => dispatch(c, handleGetPromptQueuePreferences)
);

promptQueuePreferenceRoutes.put(
  "/prompt-queue-preferences",
  admit({ ...SCM_AGNOSTIC_HUMAN_USER_ROUTE, authorization: activeSelf({ auditAllowed: true }) }),
  (c) => dispatch(c, handleSetPromptQueuePreferences)
);
