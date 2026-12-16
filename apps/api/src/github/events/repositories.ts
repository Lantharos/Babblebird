import { and, eq, inArray, ne, sql } from "drizzle-orm"
import { db, schema } from "../../db/core.ts"
import { randomId } from "../../lib/ids.ts"
import { republish } from "../../strings/client.ts"
import { scan } from "../../sync/jobs.ts"
import { MAIN_REPO } from "../../sync/layout/config.ts"
import { github, maybe } from "../api.ts"
import { installationToken } from "../app.ts"

interface RepoDetails {
  id: number
  name: string
  private: boolean
  description: string | null
  default_branch: string
  owner: { login: string }
}

export const slugOf = (owner: string, name: string) => `${owner}/${name}`.toLowerCase()

async function claimedBy(fullName: string) {
  return db
    .select({ id: schema.linkedRepo.projectId })
    .from(schema.linkedRepo)
    .innerJoin(schema.project, eq(schema.project.id, schema.linkedRepo.projectId))
    .where(and(eq(schema.linkedRepo.repo, fullName.toLowerCase()), ne(schema.project.state, "removed")))
}

export async function addRepositories(installationId: number, repos: { full_name: string }[]) {
  const token = await installationToken(installationId)
  for (const { full_name } of repos) {
    const claiming = await claimedBy(full_name)
    if (claiming.length) {
      for (const project of claiming) await scan(project.id, {}, { reason: "install" })
      continue
    }
    const repo = await github<RepoDetails>(`/repos/${full_name}`, { token })
    const branch = await maybe(
      github<{ commit: { sha: string } }>(
        `/repos/${full_name}/branches/${encodeURIComponent(repo.default_branch)}`,
        { token },
      ),
    )
    const values = {
      installationId,
      owner: repo.owner.login,
      name: repo.name,
      slug: slugOf(repo.owner.login, repo.name),
      description: repo.description,
      private: repo.private,
      defaultBranch: repo.default_branch,
      state: branch ? ("scanning" as const) : ("empty" as const),
    }
    const [saved] = await db
      .insert(schema.project)
      .values({ id: randomId(), repoId: repo.id, ...values })
      .onConflictDoUpdate({ target: schema.project.repoId, set: values })
      .returning({ id: schema.project.id })
    await republish([saved!])
    if (branch) await scan(saved!.id, { [MAIN_REPO]: branch.commit.sha }, { reason: "install" })
  }
}

export async function missingRepositories(installationId: number) {
  const token = await installationToken(installationId)
  const listed: { id: number; full_name: string }[] = []
  for (let page = 1; ; page++) {
    const found = await github<{ repositories: { id: number; full_name: string }[] }>(
      `/installation/repositories?per_page=100&page=${page}`,
      { token },
    )
    listed.push(...found.repositories)
    if (found.repositories.length < 100) break
  }
  const known = new Set(
    (
      await db
        .select({ repoId: schema.project.repoId })
        .from(schema.project)
        .where(
          sql`${schema.project.repoId} IN (SELECT value FROM json_each(${JSON.stringify(listed.map((repo) => repo.id))}))`,
        )
    ).map((row) => row.repoId),
  )
  const missing = listed.filter((repo) => !known.has(repo.id))
  await addRepositories(installationId, missing)
  return missing.map((repo) => repo.full_name)
}

export async function removeRepositories(repoIds: number[]) {
  if (!repoIds.length) return
  await db
    .update(schema.linkedRepo)
    .set({ installationId: null })
    .where(inArray(schema.linkedRepo.repoId, repoIds))
  await republish(
    await db
      .update(schema.project)
      .set({ state: "removed" })
      .where(inArray(schema.project.repoId, repoIds))
      .returning({ id: schema.project.id }),
  )
}

export async function removeInstallation(installationId: number) {
  await db
    .update(schema.linkedRepo)
    .set({ installationId: null })
    .where(eq(schema.linkedRepo.installationId, installationId))
  await republish(
    await db
      .update(schema.project)
      .set({ state: "removed" })
      .where(eq(schema.project.installationId, installationId))
      .returning({ id: schema.project.id }),
  )
  await db.delete(schema.installation).where(eq(schema.installation.id, installationId))
}

export async function updateRepository(repo: RepoDetails) {
  const [before] = await db
    .select({ id: schema.project.id, private: schema.project.private })
    .from(schema.project)
    .where(eq(schema.project.repoId, repo.id))
  await db
    .update(schema.project)
    .set({
      owner: repo.owner.login,
      name: repo.name,
      slug: slugOf(repo.owner.login, repo.name),
      description: repo.description,
      private: repo.private,
      defaultBranch: repo.default_branch,
    })
    .where(eq(schema.project.repoId, repo.id))
  await db
    .update(schema.linkedRepo)
    .set({ owner: repo.owner.login, name: repo.name, defaultBranch: repo.default_branch })
    .where(eq(schema.linkedRepo.repoId, repo.id))
  if (before && before.private !== repo.private) await republish([before])
}
