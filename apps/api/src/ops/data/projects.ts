import { and, desc, eq, inArray, isNotNull, isNull, like, or, type SQL, sql } from "drizzle-orm"
import { db, schema } from "../../db/core.ts"
import { languagesProgress } from "../../projects/progress.ts"
import { query, queryOne } from "../../strings/client.ts"
import { MAIN_REPO } from "../../sync/layout/config.ts"

const TRANSLATORS = 50
const READS = 10

function projectQuery() {
  return db
    .select({
      project: schema.project,
      account: schema.installation.account,
      installationSuspended: schema.installation.suspended,
      linkedSends: sql<number>`EXISTS (SELECT 1 FROM ${schema.linkedRepo} WHERE ${schema.linkedRepo.projectId} = ${schema.project.id} AND ${schema.linkedRepo.delivery} != 'off')`,
    })
    .from(schema.project)
    .leftJoin(schema.installation, eq(schema.installation.id, schema.project.installationId))
}

type Row = Awaited<ReturnType<ReturnType<typeof projectQuery>["execute"]>>[number]

function view({ project, account, installationSuspended, linkedSends }: Row) {
  return {
    ...project,
    account,
    installationSuspended: installationSuspended ?? false,
    sends: project.delivery !== "off" || Boolean(linkedSends),
  }
}

export type ProjectView = ReturnType<typeof view>

function matching(query: string): SQL | undefined {
  if (!query) return undefined
  const pattern = `%${query}%`
  return or(
    eq(schema.project.id, query),
    like(schema.project.slug, pattern.toLowerCase()),
    like(schema.project.description, pattern),
  )
}

export interface ProjectFilters {
  state?: ProjectView["state"]
  delivery?: ProjectView["delivery"]
  paused?: boolean
  private?: boolean
}

export interface ReadEntry {
  at: number
  sha: string
  reason: "install" | "push" | "manual" | "automatic"
  by: string | null
  message: string | null
  sourceFiles: number
  translationFiles: number
}

export const projects = {
  async byId(id: string) {
    const [row] = await projectQuery().where(eq(schema.project.id, id))
    return row ? view(row) : null
  },
  async search(query: string, limit: number) {
    return (await projectQuery().where(matching(query)).limit(limit)).map(view)
  },
  async browse(query: string, filters: ProjectFilters, cursor: string | null, limit: number) {
    const offset = Number(cursor ?? 0)
    const rows = await projectQuery()
      .where(
        and(
          matching(query),
          filters.state ? eq(schema.project.state, filters.state) : undefined,
          filters.delivery ? eq(schema.project.delivery, filters.delivery) : undefined,
          filters.paused === undefined
            ? undefined
            : filters.paused
              ? isNotNull(schema.project.pausedAt)
              : isNull(schema.project.pausedAt),
          filters.private === undefined ? undefined : eq(schema.project.private, filters.private),
        ),
      )
      .orderBy(desc(schema.project.createdAt))
      .limit(limit)
      .offset(offset)
    return { records: rows.map(view), cursor: rows.length === limit ? String(offset + limit) : null }
  },
  async ofInstallation(installationId: number) {
    const rows = await projectQuery()
      .where(eq(schema.project.installationId, installationId))
      .orderBy(schema.project.slug)
    return rows.map(view)
  },
  async slugs(ids: string[]) {
    if (!ids.length) return new Map<string, string>()
    const rows = await db
      .select({ id: schema.project.id, slug: schema.project.slug })
      .from(schema.project)
      .where(inArray(schema.project.id, [...new Set(ids)]))
    return new Map(rows.map((row) => [row.id, row.slug]))
  },
  members(projectId: string) {
    return db
      .select({ member: schema.member, user: schema.user })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(eq(schema.member.projectId, projectId))
      .orderBy(schema.member.createdAt)
  },
  languages(project: ProjectView) {
    return languagesProgress(project, project.languages)
  },
  translators(project: ProjectView) {
    return query<{ user_id: string; edits: number; last: number }>(
      project,
      `SELECT user_id, count(*) edits, max(at) last FROM activity WHERE user_id IS NOT NULL
       GROUP BY user_id ORDER BY edits DESC LIMIT ${TRANSLATORS}`,
    )
  },
  async reads(project: ProjectView) {
    const rows = await query<{ detail: string; at: number }>(
      project,
      `SELECT detail, at FROM activity WHERE kind = 'synced' ORDER BY id DESC LIMIT ${READS}`,
    )
    return rows.map((row): ReadEntry => ({ at: row.at, ...JSON.parse(row.detail) }))
  },
  async counts(project: ProjectView) {
    const counts = await queryOne<{ glossary: number }>(
      project,
      "SELECT count(*) glossary FROM glossary WHERE NOT deleted",
    )
    return { glossaryTerms: counts?.glossary ?? 0 }
  },
  async deliveries(project: ProjectView) {
    const [sent, linked, waiting] = await Promise.all([
      db.query.delivery.findMany({ where: eq(schema.delivery.projectId, project.id) }),
      db.query.linkedRepo.findMany({ where: eq(schema.linkedRepo.projectId, project.id) }),
      query<{ repo: string; files: number }>(
        project,
        "SELECT f.repo, count(*) files FROM pending p JOIN file f ON f.id = p.file_id GROUP BY f.repo",
      ),
    ])
    return [
      { repo: MAIN_REPO, owner: project.owner, name: project.name, delivery: project.delivery },
      ...linked,
    ].map(({ repo, owner, name, delivery }) => ({
      owner,
      name,
      delivery,
      waitingFiles: waiting.find((row) => row.repo === repo)?.files ?? 0,
      sent: sent.find((row) => row.repo === repo),
    }))
  },
}
