/**
 * The reads the new-session picker makes, with a personal access token and without one, through the
 * deployed Worker against real D1: teams and the model list, which every browser user reads and a
 * token reads only with sessions.create, and the repository and environment catalogs, which a token
 * reads with their own read permissions.
 */

import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthorizationService } from "../../src/authorization/service";
import { EnvironmentStore } from "../../src/db/environments";
import { TeamMembershipStore } from "../../src/db/team-memberships";
import { TeamRepositoryGrantStore } from "../../src/db/team-repository-grants";
import { TeamStore } from "../../src/db/teams";
import { REPOS_CACHE_KEY, reposCacheIdentity } from "../../src/repos/cache";
import { cleanD1Tables } from "./cleanup";
import { seedActiveUser, serviceFetch } from "./helpers";
import {
  BASE,
  expectRefusal,
  issueToken,
  OTHER,
  OWNER,
  seedTokenOwners,
  withToken,
} from "./personal-access-token-helpers";

const VIEWER = "66666666666666666666666666666666";
const TARGET_READS = ["sessions.create", "repositories.read", "environments.read"] as const;

const repos = [1, 2].map((id) => ({
  id,
  owner: "acme",
  name: `repo-${id}`,
  fullName: `acme/repo-${id}`,
  description: null,
  private: true,
  archived: false,
  defaultBranch: "main",
}));

let teamId: string;
let otherTeamId: string;

/** One environment with one repository, owned by `ownerTeamId` (null for the workspace). */
async function seedEnvironment(id: string, ownerTeamId: string | null, repo: "repo-1" | "repo-2") {
  await new EnvironmentStore(env.DB).create(
    {
      id,
      owner_team_id: ownerTeamId,
      name: id,
      description: null,
      prebuild_enabled: 0,
      channel_associations: null,
      created_at: 1,
      updated_at: 1,
    },
    [
      {
        position: 0,
        repo_owner: "acme",
        repo_name: repo,
        repo_id: Number(repo.slice("repo-".length)),
        base_branch: "main",
      },
    ]
  );
}

/**
 * OWNER belongs to Web, granted repo-1, with its own environment; OTHER belongs to Data. The
 * workspace has one environment of its own, and the installation two repositories.
 */
beforeEach(async () => {
  await seedTokenOwners();
  await seedActiveUser(VIEWER);
  await env.DB.prepare(
    "UPDATE user_role_assignments SET role_id = 'role_builtin_viewer' WHERE user_id = ?"
  )
    .bind(VIEWER)
    .run();
  const teams = new TeamStore(env.DB);
  teamId = (await teams.create({ slug: "web", name: "Web", joinPolicy: "invite_only" })).id;
  otherTeamId = (await teams.create({ slug: "data", name: "Data", joinPolicy: "invite_only" })).id;
  const memberships = new TeamMembershipStore(env.DB);
  await memberships.add(teamId, OWNER);
  await memberships.add(teamId, VIEWER);
  await memberships.add(otherTeamId, OTHER);
  await new TeamRepositoryGrantStore(env.DB).add(teamId, {
    kind: "repository",
    repoExternalId: 1,
    owner: "acme",
    name: "repo-1",
  });
  await seedEnvironment("env_web", teamId, "repo-1");
  await seedEnvironment("env_workspace", null, "repo-2");
  await env.REPOS_CACHE.put(
    REPOS_CACHE_KEY,
    JSON.stringify({
      repos,
      cachedAt: "2026-10-01T00:00:00.000Z",
      freshUntil: Date.now() + 60_000,
      scmIdentity: await reposCacheIdentity(env),
    })
  );
});
afterEach(async () => {
  await env.REPOS_CACHE.delete(REPOS_CACHE_KEY);
  await cleanD1Tables();
});

describe("discovery reads for a browser user", () => {
  it("serves teams and the model list to a viewer, who cannot create sessions", async () => {
    // Signing in assigns the viewer role; the routes must not ask for what it lacks.
    const as = { userId: VIEWER, role: "viewer" } as const;
    const teams = await serviceFetch(`${BASE}/me/teams`, { as });
    const { permissions } = await new AuthorizationService(env.DB).getEffectiveAuthorization(
      VIEWER
    );
    expect(permissions).not.toContain("sessions.create");

    expect(teams.status).toBe(200);
    const body = await teams.json<{ teams: { id: string; role: string }[] }>();
    expect(body.teams).toEqual([expect.objectContaining({ id: teamId, role: "member" })]);

    const models = await serviceFetch(`${BASE}/model-preferences`, { as });
    expect(models.status).toBe(200);
    await expect(models.json()).resolves.toMatchObject({ enabledModels: expect.any(Array) });
  });

  it("serves them to a member as before", async () => {
    const as = { userId: OWNER, role: "member" } as const;
    expect((await serviceFetch(`${BASE}/me/teams`, { as })).status).toBe(200);
    expect((await serviceFetch(`${BASE}/model-preferences`, { as })).status).toBe(200);
  });
});

describe("teams and the model list with a token", () => {
  it("are refused without sessions.create, naming it", async () => {
    const reader = await issueToken(OWNER, ["sessions.read", ...TARGET_READS.slice(1)]);
    for (const path of ["/me/teams", "/model-preferences"]) {
      const response = await withToken(reader, path);
      expect(response.status, path).toBe(403);
      await expect(response.json(), path).resolves.toMatchObject({
        code: "permission_required",
        permission: "sessions.create",
      });
    }
  });

  it("are served with sessions.create, as the token's owner", async () => {
    const creator = await issueToken(OWNER, ["sessions.create"]);

    const teams = await withToken(creator, "/me/teams");
    expect(teams.status).toBe(200);
    const body = await teams.json<{ teams: { id: string }[]; requireTeamOnCreate: boolean }>();
    expect(body.teams.map((team) => team.id)).toEqual([teamId]);
    expect(body.requireTeamOnCreate).toBe(false);

    const models = await withToken(creator, "/model-preferences");
    expect(models.status).toBe(200);
    await expect(models.json()).resolves.toMatchObject({ enabledModels: expect.any(Array) });
  });

  it("are refused when the owner does not hold sessions.create, though the token was granted it", async () => {
    const token = await issueToken(VIEWER, ["sessions.create"]);
    for (const path of ["/me/teams", "/model-preferences"]) {
      await expectRefusal(await withToken(token, path), 403, "permission_required");
    }
  });
});

describe("the catalogs with a token", () => {
  it("are served only with their own read permission", async () => {
    const creator = await issueToken(OWNER, ["sessions.create"]);
    const reposRefused = await withToken(creator, "/repos");
    expect(reposRefused.status).toBe(403);
    await expect(reposRefused.json()).resolves.toMatchObject({
      permission: "repositories.read",
    });
    const environmentsRefused = await withToken(creator, "/environments");
    expect(environmentsRefused.status).toBe(403);
    await expect(environmentsRefused.json()).resolves.toMatchObject({
      permission: "environments.read",
    });

    const reader = await issueToken(OWNER, ["repositories.read", "environments.read"]);
    const listed = await withToken(reader, "/repos");
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject({ repos });
    const environments = await withToken(reader, "/environments");
    expect(environments.status).toBe(200);
    const { environments: rows } = await environments.json<{ environments: { id: string }[] }>();
    expect(rows.map((row) => row.id).sort()).toEqual(["env_web", "env_workspace"]);
  });

  it("scope to a team the owner belongs to, as the picker asks, and hide one they do not", async () => {
    const reader = await issueToken(OWNER, ["repositories.read", "environments.read"]);

    const teamRepos = await withToken(reader, `/repos?teamId=${teamId}`);
    expect(teamRepos.status).toBe(200);
    await expect(teamRepos.json()).resolves.toMatchObject({
      repos: [repos[0]],
      teamHasRepositoryGrants: true,
    });
    const teamEnvironments = await withToken(reader, `/environments?teamId=${teamId}`);
    const { environments } = await teamEnvironments.json<{ environments: { id: string }[] }>();
    // The team's own environment; the workspace's needs repo-2, which the team was not granted.
    expect(environments.map((row) => row.id)).toEqual(["env_web"]);
    const workspaceOnly = await withToken(reader, "/environments?ownerTeamId=null");
    const { environments: workspace } = await workspaceOnly.json<{
      environments: { id: string }[];
    }>();
    expect(workspace.map((row) => row.id)).toEqual(["env_workspace"]);

    for (const path of [`/repos?teamId=${otherTeamId}`, `/environments?teamId=${otherTeamId}`]) {
      expect((await withToken(reader, path)).status, path).toBe(404);
    }
  });
});
