/**
 * Discovery tools: where a new session can go, and which models it can run.
 *
 * They read the routes the web app's new-session picker reads, and group the answers as the picker
 * does. A session that belongs to a team launches only with what the team was granted, and only
 * its members create it, so targets come per team: the teams from `GET /me/teams`, each with
 * `GET /repos?teamId=` and `GET /environments?teamId=`, plus what a session without a team can use
 * (every repository, and the workspace's own environments) unless the workspace requires a team.
 *
 * A token reaches the team and model lists only with `sessions.create`: it reads them to choose
 * where a new session goes, so both tools ask for it.
 */

import {
  DEFAULT_HARNESS,
  getHarnessLabel,
  getHarnessReasoningConfig,
  harnessIdSchema,
  harnessSupportsModel,
  type HarnessId,
} from "@open-inspect/shared/harnesses";
import {
  DEFAULT_ENABLED_MODELS,
  MODEL_OPTIONS,
  normalizeValidModels,
} from "@open-inspect/shared/models";
import { environmentSchema } from "@open-inspect/shared/types/environments";
import { installationRepositorySchema } from "@open-inspect/shared/types/repository-catalog";
import { meTeamsResponseSchema, teamResponseSchema } from "@open-inspect/shared/types/teams";
import { z } from "zod";
import { ControlPlaneError, type ControlPlaneClient } from "./client";
import { defineTool, parseResponse, type ToolDefinition } from "./definition";

/**
 * How many repositories, and how many environments, one call lists for each team by default, and
 * at most. A team granted the whole installation can reach thousands of repositories, and a tool
 * result a client cannot hold is no answer at all; `search` and `team_id` narrow it instead.
 */
const DEFAULT_TARGET_LIMIT = 50;
const MAX_TARGET_LIMIT = 200;

/**
 * The control plane's answers, projected onto what these tools read. Unknown keys are stripped
 * rather than refused, as the other tools do, since a client may talk to a newer deployment.
 */
const teamsSchema = z
  .object({
    requireTeamOnCreate: meTeamsResponseSchema.shape.requireTeamOnCreate,
    teams: z.array(
      teamResponseSchema
        .pick({
          id: true,
          name: true,
          defaultVisibility: true,
          defaultEnvironmentId: true,
          archivedAt: true,
        })
        .strip()
    ),
  })
  .strip();

type Team = z.output<typeof teamsSchema>["teams"][number];

const reposSchema = z
  .object({
    repos: z.array(installationRepositorySchema.pick({ owner: true, name: true }).strip()),
    teamHasRepositoryGrants: z.boolean().optional(),
  })
  .strip();

const environmentsSchema = z
  .object({
    environments: z.array(
      environmentSchema
        .pick({ id: true, name: true })
        .extend({
          repositories: z.array(z.object({ repoOwner: z.string(), repoName: z.string() }).strip()),
        })
        .strip()
    ),
  })
  .strip();

const modelPreferencesSchema = z.object({ enabledModels: z.array(z.string()) }).strip();

/**
 * GET a discovery route. `/me/teams` serves every deployment, but the catalogs and the model list
 * are implemented only for GitHub, and another provider's 501 says so in terms of a route the
 * model never asked for.
 */
async function read(
  client: ControlPlaneClient,
  what: string,
  path: string,
  query?: Record<string, string>
): Promise<unknown> {
  try {
    return await client.get(path, query);
  } catch (cause) {
    if (cause instanceof ControlPlaneError && cause.status === 501) {
      throw new Error(
        `${what} is not supported on this deployment: its source control provider does not ` +
          `implement GET ${path} yet.`
      );
    }
    throw cause;
  }
}

/** What narrows a call's lists: a search term, and how many of each to list. */
interface TargetFilter {
  search: string | undefined;
  limit: number;
}

/** A catalog's targets for one bucket, filtered and cut to the limit, with how many matched. */
async function targetsFor(
  client: ControlPlaneClient,
  scope: { teamId: string } | { ownerTeamId: "null" },
  filter: TargetFilter
) {
  const what = "Listing session targets";
  const [repos, environments] = await Promise.all([
    read(client, what, "/repos", "teamId" in scope ? { teamId: scope.teamId } : undefined).then(
      (body) => parseResponse(reposSchema, body, "repository list")
    ),
    read(client, what, "/environments", scope).then((body) =>
      parseResponse(environmentsSchema, body, "environment list")
    ),
  ]);
  const needle = filter.search?.toLowerCase();
  const matches = (value: string) => needle === undefined || value.toLowerCase().includes(needle);
  const repositories = repos.repos
    .map((repo) => `${repo.owner}/${repo.name}`)
    .filter((fullName) => matches(fullName));
  const matchedEnvironments = environments.environments
    .map((environment) => ({
      id: environment.id,
      name: environment.name,
      repositories: environment.repositories.map(
        (repository) => `${repository.repoOwner}/${repository.repoName}`
      ),
    }))
    .filter((environment) => matches(environment.name) || environment.repositories.some(matches));
  return {
    repositories: repositories.slice(0, filter.limit),
    repositoryCount: repositories.length,
    environments: matchedEnvironments.slice(0, filter.limit),
    environmentCount: matchedEnvironments.length,
    // As the picker says it: a team without grants launches no repository at all.
    ...(repos.teamHasRepositoryGrants === false
      ? { note: "This team has no repository grants." }
      : {}),
  };
}

type Targets = Awaited<ReturnType<typeof targetsFor>>;

function teamTargets(client: ControlPlaneClient, team: Team, filter: TargetFilter) {
  return targetsFor(client, { teamId: team.id }, filter).then((targets) => ({
    id: team.id,
    name: team.name,
    defaultVisibility: team.defaultVisibility,
    defaultEnvironmentId: team.defaultEnvironmentId,
    ...targets,
  }));
}

/** A note when any list was cut, so a short list is not read as everything there is. */
function truncationNote(buckets: readonly Targets[]) {
  const cut = buckets.some(
    (bucket) =>
      bucket.repositories.length < bucket.repositoryCount ||
      bucket.environments.length < bucket.environmentCount
  );
  return cut
    ? {
        truncated:
          "Some lists are cut to limit; repositoryCount and environmentCount say how many " +
          "matched. Narrow with search or team_id, or raise limit.",
      }
    : {};
}

/** The models enabled for the workspace that `harness` can run, in the picker's order. */
function modelsFor(harness: HarnessId, enabledModels: readonly string[]) {
  const normalized = normalizeValidModels(enabledModels);
  // An empty list is never stored; the picker shows the defaults for it, as does this.
  const enabled = new Set<string>(normalized.length > 0 ? normalized : DEFAULT_ENABLED_MODELS);
  return MODEL_OPTIONS.flatMap((group) =>
    group.models
      .filter((model) => enabled.has(model.id) && harnessSupportsModel(harness, model.id))
      .map((model) => {
        const reasoning = getHarnessReasoningConfig(harness, model.id);
        return {
          id: model.id,
          name: model.name,
          provider: group.category,
          description: model.description,
          ...(reasoning
            ? { reasoningEfforts: reasoning.efforts, defaultReasoningEffort: reasoning.default }
            : {}),
        };
      })
  );
}

export const DISCOVERY_TOOLS: ToolDefinition[] = [
  defineTool({
    name: "list_session_targets",
    scopes: ["sessions.create", "repositories.read", "environments.read"],
    title: "List where a session can start",
    readOnly: true,
    description:
      "List where a new session can start, as the web app's new-session picker offers it: each " +
      "team the token's owner belongs to, with the repositories and environments that team's " +
      "sessions can use, and, unless the workspace requires a team, the repositories and " +
      "environments a session without a team can use (withoutTeam). An owner in no team gets " +
      "one flat list. Call before create_session, and pass a team's id as team_id with one of " +
      "its repositories (split owner/name at the last /, as repo_owner and repo_name) or " +
      "environments (environment_id); a team's sessions may use only what it was granted. Lists " +
      "are cut to limit, with counts of how many matched; narrow with search or team_id.",
    inputSchema: {
      team_id: z
        .string()
        .min(1)
        .optional()
        .describe("Only this team (team_…), one the token's owner belongs to"),
      search: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          "Only repositories whose owner/name contains this, ignoring case, and environments " +
            "whose name or repositories do"
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_TARGET_LIMIT)
        .optional()
        .describe(
          `Most repositories, and most environments, listed for each team. Defaults to ${DEFAULT_TARGET_LIMIT}.`
        ),
    },
    run: async (client, args) => {
      const filter = { search: args.search, limit: args.limit ?? DEFAULT_TARGET_LIMIT };
      const membership = parseResponse(
        teamsSchema,
        await read(client, "Listing session targets", "/me/teams"),
        "team list"
      );
      const { requireTeamOnCreate } = membership;
      // Archived teams accept no new sessions, so the picker leaves them out too.
      const teams = membership.teams.filter((team) => team.archivedAt === null);

      if (args.team_id !== undefined) {
        const team = teams.find((candidate) => candidate.id === args.team_id);
        if (!team) {
          throw new Error(
            `${args.team_id} is not an active team the token's owner belongs to, and only ` +
              "members create a team's sessions. Call list_session_targets without team_id to " +
              "see the owner's teams."
          );
        }
        const bucket = await teamTargets(client, team, filter);
        return { requireTeamOnCreate, teams: [bucket], ...truncationNote([bucket]) };
      }

      if (teams.length === 0) {
        if (requireTeamOnCreate) {
          throw new Error(
            "This workspace requires every new session to belong to a team, and the token's " +
              "owner is not a member of any active team, so they cannot create a session yet. " +
              "A team lead or workspace administrator can add them to a team under Settings > Teams."
          );
        }
        const flat = await targetsFor(client, { ownerTeamId: "null" }, filter);
        return { requireTeamOnCreate, ...flat, ...truncationNote([flat]) };
      }

      const [teamBuckets, withoutTeam] = await Promise.all([
        Promise.all(teams.map((team) => teamTargets(client, team, filter))),
        requireTeamOnCreate ? null : targetsFor(client, { ownerTeamId: "null" }, filter),
      ]);
      return {
        requireTeamOnCreate,
        teams: teamBuckets,
        ...(withoutTeam ? { withoutTeam } : {}),
        ...truncationNote(withoutTeam ? [...teamBuckets, withoutTeam] : teamBuckets),
      };
    },
  }),
  defineTool({
    name: "list_models",
    scopes: ["sessions.create"],
    title: "List the models a session can use",
    readOnly: true,
    description:
      "List the models a new session can use: those enabled for the workspace that the harness " +
      "can run, with each model's provider and the reasoning efforts it takes. Pass a model's " +
      "id as create_session's model, and one of its reasoningEfforts as reasoning_effort, with " +
      "the same harness. Without a model, a session uses the deployment's default.",
    inputSchema: {
      harness: harnessIdSchema
        .optional()
        .describe(
          "Agent harness the session will use. Defaults to the installation's built-in harness."
        ),
    },
    run: async (client, args) => {
      const harness = args.harness ?? DEFAULT_HARNESS;
      const { enabledModels } = parseResponse(
        modelPreferencesSchema,
        await read(client, "Listing models", "/model-preferences"),
        "model list"
      );
      const models = modelsFor(harness, enabledModels);
      return {
        harness,
        models,
        // As the picker says it, rather than an empty list the model might take for an error.
        ...(models.length === 0
          ? { note: `No enabled models can run on ${getHarnessLabel(harness)}.` }
          : {}),
      };
    },
  }),
];
