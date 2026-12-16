import { and, eq, notInArray, sql } from "drizzle-orm"
import { db, type ProjectRow, schema } from "../db/core.ts"
import { github, maybe } from "../github/api.ts"
import { appToken, installationToken } from "../github/app.ts"
import { type LinkedRepoRow, linkedTarget, type Target } from "./target.ts"

interface Installation {
  id: number
  permissions: Record<string, string>
}

interface RepoDetails {
  id: number
  name: string
  default_branch: string
  owner: { login: string }
}

export type Located = { target: Target; problem: string | null } | { target: null; problem: string }

export interface LinkedName {
  key: string
  fullName: string
}

function where(projectId: string, key: string) {
  return and(eq(schema.linkedRepo.projectId, projectId), eq(schema.linkedRepo.repo, key))
}

export async function claimLinked({ id: projectId, delivery }: ProjectRow, repos: LinkedName[]) {
  await db.delete(schema.linkedRepo).where(
    and(
      eq(schema.linkedRepo.projectId, projectId),
      notInArray(
        schema.linkedRepo.repo,
        repos.map((repo) => repo.key),
      ),
    ),
  )
  if (repos.length)
    await db
      .insert(schema.linkedRepo)
      .values(
        repos.map(({ key, fullName }) => {
          const [owner, name] = fullName.split("/") as [string, string]
          return { projectId, repo: key, owner, name, delivery }
        }),
      )
      .onConflictDoUpdate({
        target: [schema.linkedRepo.projectId, schema.linkedRepo.repo],
        set: { owner: sql`excluded.owner`, name: sql`excluded.name` },
      })
}

export async function settleLinked(projectId: string, key: string, values: Partial<LinkedRepoRow>) {
  await db.update(schema.linkedRepo).set(values).where(where(projectId, key))
}

export async function locateLinked(project: ProjectRow, { key, fullName }: LinkedName): Promise<Located> {
  if (key.split("/")[0] !== project.owner.toLowerCase())
    return {
      target: null,
      problem: `${fullName} belongs to another account. Areas can only come from repositories of ${project.owner}.`,
    }
  const installation = await maybe(
    github<Installation>(`/repos/${key}/installation`, { token: await appToken() }),
  )
  if (!installation) {
    await settleLinked(project.id, key, { installationId: null })
    return { target: null, problem: `Babblebird isn’t installed on ${fullName}, so its areas can’t sync.` }
  }
  const token = await installationToken(installation.id)
  const details = await github<RepoDetails>(`/repos/${key}`, { token })
  const [settled] = await db
    .update(schema.linkedRepo)
    .set({
      owner: details.owner.login,
      name: details.name,
      repoId: details.id,
      installationId: installation.id,
      defaultBranch: details.default_branch,
    })
    .where(where(project.id, key))
    .returning()
  const target = await linkedTarget(settled!)
  const writable = installation.permissions.contents === "write"
  return {
    target,
    problem: writable
      ? null
      : `Babblebird can read ${target.owner}/${target.name} but not write to it. Accept the app’s permissions on GitHub.`,
  }
}
