import { and, eq, ne } from "drizzle-orm"
import { db, type ProjectRow, schema } from "../db/core.ts"
import { MAIN_REPO } from "../sync/layout/config.ts"

export interface Owner {
  project: ProjectRow
  key: string
  branch: string | null
  installed: boolean
}

export async function ownersOf(repoId: number): Promise<Owner[]> {
  const [own, linked] = await Promise.all([
    db.query.project.findFirst({ where: eq(schema.project.repoId, repoId) }),
    db
      .select({ project: schema.project, link: schema.linkedRepo })
      .from(schema.linkedRepo)
      .innerJoin(schema.project, eq(schema.project.id, schema.linkedRepo.projectId))
      .where(and(eq(schema.linkedRepo.repoId, repoId), ne(schema.project.state, "removed"))),
  ])
  return [
    ...(own ? [{ project: own, key: MAIN_REPO, branch: own.defaultBranch, installed: true }] : []),
    ...linked.map(({ project, link }) => ({
      project,
      key: link.repo,
      branch: link.defaultBranch,
      installed: link.installationId !== null,
    })),
  ]
}
