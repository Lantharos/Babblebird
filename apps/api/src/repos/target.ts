import type { Delivery } from "@babblebird/protocol"
import { and, eq } from "drizzle-orm"
import { db, type ProjectRow, schema } from "../db/core.ts"
import { installationToken } from "../github/app.ts"
import type { Repo } from "../github/repo.ts"
import { MAIN_REPO } from "../sync/layout/config.ts"

export type LinkedRepoRow = typeof schema.linkedRepo.$inferSelect

export interface Target extends Repo {
  key: string
  branch: string
  delivery: Delivery
}

export const sends = (delivery: Delivery | undefined) => delivery !== undefined && delivery !== "off"

export class NotInstalled extends Error {}

export async function mainTarget(project: ProjectRow): Promise<Target> {
  return {
    key: MAIN_REPO,
    owner: project.owner,
    name: project.name,
    branch: project.defaultBranch,
    delivery: project.delivery,
    token: await installationToken(project.installationId),
  }
}

export async function linkedTarget(row: LinkedRepoRow): Promise<Target> {
  if (!row.installationId || !row.defaultBranch) throw new NotInstalled(`${row.owner}/${row.name}`)
  return {
    key: row.repo,
    owner: row.owner,
    name: row.name,
    branch: row.defaultBranch,
    delivery: row.delivery,
    token: await installationToken(row.installationId),
  }
}

export function linkedRepos(projectId: string) {
  return db.query.linkedRepo.findMany({ where: eq(schema.linkedRepo.projectId, projectId) })
}

export async function deliverySettings(project: ProjectRow) {
  const linked = await linkedRepos(project.id)
  return new Map<string, Delivery>([
    [MAIN_REPO, project.delivery],
    ...linked.map((row) => [row.repo, row.delivery] as const),
  ])
}

export async function targetOf(project: ProjectRow, key: string) {
  if (key === MAIN_REPO) return mainTarget(project)
  const row = await db.query.linkedRepo.findFirst({
    where: and(eq(schema.linkedRepo.projectId, project.id), eq(schema.linkedRepo.repo, key)),
  })
  if (!row) throw new NotInstalled(key)
  return linkedTarget(row)
}
