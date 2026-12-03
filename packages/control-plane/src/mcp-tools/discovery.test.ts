import { getHarnessReasoningConfig } from "@open-inspect/shared/harnesses";
import { DEFAULT_ENABLED_MODELS } from "@open-inspect/shared/models";
import { describe, expect, it } from "vitest";
import { ControlPlaneError } from "./client";
import { TOOLS, type ToolDefinition } from "./tools";
import { fakeToolClient } from "./tool-surface.test-support";

function tool(name: string): ToolDefinition {
  const found = TOOLS.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`No such tool: ${name}`);
  return found;
}

function team(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    slug: id,
    name: `Team ${id}`,
    description: null,
    joinPolicy: "invite_only",
    defaultVisibility: "team",
    defaultEnvironmentId: null,
    grantsVersion: 1,
    archivedAt: null,
    createdAt: 1,
    updatedAt: 1,
    memberCount: 2,
    capabilities: {},
    role: "member",
    ...overrides,
  };
}

function repo(fullName: string) {
  const [owner, name] = fullName.split("/");
  return {
    id: fullName.length,
    owner,
    name,
    fullName,
    description: "not listed",
    private: true,
    defaultBranch: "main",
    archived: false,
  };
}

function environment(id: string, name: string, repositories: string[]) {
  return {
    id,
    name,
    description: null,
    prebuildEnabled: false,
    createdAt: 1,
    updatedAt: 1,
    repositories: repositories.map((fullName) => {
      const [repoOwner, repoName] = fullName.split("/");
      return { repoOwner, repoName, repoId: 1, baseBranch: "main" };
    }),
  };
}

/**
 * A control plane serving the picker's routes: `/me/teams`, and per scope (a team id, or
 * `workspace` for a session without a team) the repositories and environments it can use.
 */
function catalog(options: {
  requireTeamOnCreate?: boolean;
  teams: ReturnType<typeof team>[];
  scopes: Record<
    string,
    {
      repos: string[];
      environments?: ReturnType<typeof environment>[];
      teamHasRepositoryGrants?: boolean;
    }
  >;
}) {
  return fakeToolClient({
    get: (path, query) => {
      const params = (query ?? {}) as { teamId?: string; ownerTeamId?: string };
      if (path === "/me/teams") {
        return {
          requireTeamOnCreate: options.requireTeamOnCreate ?? false,
          capabilities: { canListAllTeams: false },
          teams: options.teams,
        };
      }
      const scope =
        params.teamId ?? (params.ownerTeamId === "null" || path === "/repos" ? "workspace" : null);
      const served = scope === null ? undefined : options.scopes[scope];
      if (!served) throw new Error(`unexpected ${path} ${JSON.stringify(query)}`);
      if (path === "/repos") {
        return {
          repos: served.repos.map(repo),
          ...(params.teamId
            ? { teamHasRepositoryGrants: served.teamHasRepositoryGrants ?? true }
            : {}),
          cached: true,
        };
      }
      if (path === "/environments") {
        return { environments: served.environments ?? [], total: served.environments?.length ?? 0 };
      }
      throw new Error(`unexpected ${path}`);
    },
  });
}

describe("list_session_targets", () => {
  it("groups targets by the owner's active teams, as the picker scopes them, plus the no-team bucket", async () => {
    const { client, get } = catalog({
      teams: [
        team("team_web", { defaultEnvironmentId: "env_web" }),
        team("team_old", { archivedAt: 5 }),
        team("team_data"),
      ],
      scopes: {
        team_web: {
          repos: ["acme/web", "acme/api"],
          environments: [environment("env_web", "Web stack", ["acme/web", "acme/api"])],
        },
        team_data: { repos: ["acme/warehouse"] },
        workspace: {
          repos: ["acme/web", "acme/api", "acme/warehouse", "acme/docs"],
          environments: [environment("env_docs", "Docs", ["acme/docs"])],
        },
      },
    });

    const result = await tool("list_session_targets").run(client, {});

    expect(result).toEqual({
      requireTeamOnCreate: false,
      teams: [
        {
          id: "team_web",
          name: "Team team_web",
          defaultVisibility: "team",
          defaultEnvironmentId: "env_web",
          repositories: ["acme/web", "acme/api"],
          repositoryCount: 2,
          environments: [
            { id: "env_web", name: "Web stack", repositories: ["acme/web", "acme/api"] },
          ],
          environmentCount: 1,
        },
        {
          id: "team_data",
          name: "Team team_data",
          defaultVisibility: "team",
          defaultEnvironmentId: null,
          repositories: ["acme/warehouse"],
          repositoryCount: 1,
          environments: [],
          environmentCount: 0,
        },
      ],
      withoutTeam: {
        repositories: ["acme/web", "acme/api", "acme/warehouse", "acme/docs"],
        repositoryCount: 4,
        environments: [{ id: "env_docs", name: "Docs", repositories: ["acme/docs"] }],
        environmentCount: 1,
      },
    });
    // Each team's catalog is the team's own; a session without a team uses only the workspace's
    // environments. The archived team is never read.
    expect(get).toHaveBeenCalledWith("/repos", { teamId: "team_web" });
    expect(get).toHaveBeenCalledWith("/environments", { teamId: "team_web" });
    expect(get).toHaveBeenCalledWith("/repos", undefined);
    expect(get).toHaveBeenCalledWith("/environments", { ownerTeamId: "null" });
    expect(get).not.toHaveBeenCalledWith("/repos", { teamId: "team_old" });
  });

  it("leaves out the no-team bucket where the workspace requires a team", async () => {
    const { client, get } = catalog({
      requireTeamOnCreate: true,
      teams: [team("team_web")],
      scopes: { team_web: { repos: ["acme/web"] } },
    });

    const result = (await tool("list_session_targets").run(client, {})) as Record<string, unknown>;

    expect(result.requireTeamOnCreate).toBe(true);
    expect(result).not.toHaveProperty("withoutTeam");
    expect(result.teams).toHaveLength(1);
    expect(get).not.toHaveBeenCalledWith("/repos", undefined);
    expect(get).not.toHaveBeenCalledWith("/environments", { ownerTeamId: "null" });
  });

  it("is one flat list for an owner in no team", async () => {
    const { client } = catalog({
      teams: [team("team_old", { archivedAt: 5 })],
      scopes: { workspace: { repos: ["acme/web"] } },
    });

    await expect(tool("list_session_targets").run(client, {})).resolves.toEqual({
      requireTeamOnCreate: false,
      repositories: ["acme/web"],
      repositoryCount: 1,
      environments: [],
      environmentCount: 0,
    });
  });

  it("says why no session can be created where a team is required and the owner is in none", async () => {
    const { client, get } = catalog({ requireTeamOnCreate: true, teams: [], scopes: {} });

    await expect(tool("list_session_targets").run(client, {})).rejects.toThrow(
      /requires every new session to belong to a team, and the token's owner is not a member of any active team/
    );
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("lists one team on request, and refuses a team the owner does not belong to", async () => {
    const { client, get } = catalog({
      teams: [team("team_web"), team("team_data"), team("team_old", { archivedAt: 5 })],
      scopes: { team_web: { repos: ["acme/web"] }, workspace: { repos: [] } },
    });

    const result = (await tool("list_session_targets").run(client, { team_id: "team_web" })) as {
      teams: { id: string }[];
    };
    expect(result.teams.map((entry) => entry.id)).toEqual(["team_web"]);
    expect(result).not.toHaveProperty("withoutTeam");
    expect(get).not.toHaveBeenCalledWith("/repos", { teamId: "team_data" });

    for (const teamId of ["team_other", "team_old"]) {
      await expect(tool("list_session_targets").run(client, { team_id: teamId })).rejects.toThrow(
        `${teamId} is not an active team the token's owner belongs to`
      );
    }
  });

  it("narrows by search, cuts each list to the limit, and says what it cut", async () => {
    const { client } = catalog({
      teams: [team("team_web")],
      scopes: {
        team_web: {
          repos: ["acme/web", "acme/Web-admin", "acme/api", "acme/web-docs"],
          environments: [
            environment("env_1", "Web stack", ["acme/api"]),
            environment("env_2", "Backend", ["acme/web"]),
            environment("env_3", "Backend", ["acme/api"]),
          ],
        },
      },
      requireTeamOnCreate: true,
    });

    const narrowed = (await tool("list_session_targets").run(client, {
      search: "  WEB ",
      limit: 2,
    })) as { teams: Record<string, unknown>[]; truncated?: string };

    expect(narrowed.teams[0]).toMatchObject({
      repositories: ["acme/web", "acme/Web-admin"],
      repositoryCount: 3,
      // By name, or by a repository the environment includes.
      environments: [
        { id: "env_1", name: "Web stack" },
        { id: "env_2", name: "Backend" },
      ],
      environmentCount: 2,
    });
    expect(narrowed.truncated).toMatch(/cut to limit/);

    const whole = (await tool("list_session_targets").run(client, {})) as Record<string, unknown>;
    expect(whole).not.toHaveProperty("truncated");
  });

  it("caps limit as the description states", async () => {
    const { client, get } = catalog({ teams: [], scopes: {} });
    await expect(tool("list_session_targets").run(client, { limit: 201 })).rejects.toThrow();
    await expect(tool("list_session_targets").run(client, { limit: 0 })).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });

  it("says when a team has no repository grants, as the picker does", async () => {
    const { client } = catalog({
      requireTeamOnCreate: true,
      teams: [team("team_new")],
      scopes: { team_new: { repos: [], teamHasRepositoryGrants: false } },
    });

    const result = (await tool("list_session_targets").run(client, {})) as {
      teams: Record<string, unknown>[];
    };
    expect(result.teams[0]).toMatchObject({ note: "This team has no repository grants." });
  });

  it("says it is not supported where the source control provider does not serve the catalogs", async () => {
    const { client } = fakeToolClient({
      get: (path) => {
        if (path === "/me/teams") return { requireTeamOnCreate: false, teams: [] };
        throw new ControlPlaneError(
          `GET ${path} returned 501: {"error":"SCM provider 'gitlab' is not implemented in this deployment."}`,
          501
        );
      },
    });

    await expect(tool("list_session_targets").run(client, {})).rejects.toThrow(
      "Listing session targets is not supported on this deployment: its source control provider " +
        "does not implement GET /repos yet."
    );
  });

  it("passes any other refusal through, naming what the token lacks", async () => {
    const refusal = new ControlPlaneError(
      "GET /me/teams returned 403: {}\nThis token was not granted sessions.create",
      403
    );
    const { client } = fakeToolClient({
      get: () => {
        throw refusal;
      },
    });
    await expect(tool("list_session_targets").run(client, {})).rejects.toBe(refusal);
  });

  it("needs sessions.create beside the catalog reads", async () => {
    const { client } = fakeToolClient({});
    await expect(tool("list_session_targets").needs(client, {}, [])).resolves.toEqual({
      needed: ["sessions.create", "repositories.read", "environments.read"],
      lookUp: [],
    });
  });
});

describe("list_models", () => {
  const enabled = ["anthropic/claude-sonnet-4-6", "openai/gpt-5.5", "not-a-model"];

  it("lists the enabled models the harness can run, with their reasoning efforts", async () => {
    const { client, get } = fakeToolClient({
      get: () => ({ enabledModels: enabled, revision: 3 }),
    });

    const built = (await tool("list_models").run(client, {})) as {
      harness: string;
      models: { id: string; provider: string; reasoningEfforts?: string[] }[];
    };
    expect(get).toHaveBeenCalledWith("/model-preferences", undefined);
    expect(built.harness).toBe("opencode");
    expect(built.models.map((model) => model.id)).toEqual([
      "anthropic/claude-sonnet-4-6",
      "openai/gpt-5.5",
    ]);
    expect(built.models[0]).toMatchObject({
      name: "Claude Sonnet 4.6",
      provider: "Anthropic",
      reasoningEfforts: ["low", "medium", "high", "max"],
      defaultReasoningEffort: "high",
    });

    // Efforts are the harness's: Codex never offers the API's no-reasoning mode.
    const codex = (await tool("list_models").run(client, { harness: "codex" })) as {
      models: { id: string; reasoningEfforts?: string[] }[];
    };
    expect(codex.models.map((model) => model.id)).toEqual(["openai/gpt-5.5"]);
    expect(codex.models[0]?.reasoningEfforts).toEqual(
      getHarnessReasoningConfig("codex", "openai/gpt-5.5")?.efforts
    );
    expect(codex.models[0]?.reasoningEfforts).not.toContain("none");

    const claude = (await tool("list_models").run(client, { harness: "claude" })) as {
      models: { id: string }[];
    };
    expect(claude.models.map((model) => model.id)).toEqual(["anthropic/claude-sonnet-4-6"]);
  });

  it("falls back to the default models for an empty list, as the picker does", async () => {
    const { client } = fakeToolClient({ get: () => ({ enabledModels: [] }) });
    const result = (await tool("list_models").run(client, {})) as { models: { id: string }[] };
    expect(result.models.map((model) => model.id)).toEqual(DEFAULT_ENABLED_MODELS);
  });

  it("says when no enabled model can run on the harness", async () => {
    const { client } = fakeToolClient({
      get: () => ({ enabledModels: ["anthropic/claude-sonnet-4-6"] }),
    });
    await expect(tool("list_models").run(client, { harness: "codex" })).resolves.toEqual({
      harness: "codex",
      models: [],
      note: "No enabled models can run on Codex.",
    });
  });

  it("says it is not supported where the source control provider does not serve it", async () => {
    const { client } = fakeToolClient({
      get: (path) => {
        throw new ControlPlaneError(`GET ${path} returned 501: {}`, 501);
      },
    });
    await expect(tool("list_models").run(client, {})).rejects.toThrow(
      "Listing models is not supported on this deployment: its source control provider does not " +
        "implement GET /model-preferences yet."
    );
  });

  it("needs sessions.create", async () => {
    const { client } = fakeToolClient({});
    await expect(tool("list_models").needs(client, {}, [])).resolves.toEqual({
      needed: ["sessions.create"],
      lookUp: [],
    });
  });
});
