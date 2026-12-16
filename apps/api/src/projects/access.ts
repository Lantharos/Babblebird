import type { Abilities, Role } from "@babblebird/protocol"
import { and, eq, ne } from "drizzle-orm"
import type { Viewer } from "../auth/session.ts"
import { db, type ProjectRow, schema } from "../db/core.ts"
import { github, maybe } from "../github/api.ts"
import { installationToken } from "../github/app.ts"
import { fail } from "../lib/http.ts"
import { linkedRepos } from "../repos/target.ts"

export type MemberRow = typeof schema.member.$inferSelect

export const PAUSED = "Babblebird has paused this project for now, so it can't take translations"

const RECHECK_MS = 6 * 60 * 60_000
const WRITE = new Set(["admin", "maintain", "write"])

export async function findProject(owner: string, name: string) {
  const project = await db.query.project.findFirst({
    where: and(
      eq(schema.project.slug, `${owner}/${name}`.toLowerCase()),
      ne(schema.project.state, "removed"),
    ),
  })
  if (!project) fail(404, "There's no such project")
  return project
}

interface GitHubRole {
  role: Role
  areas: string[] | null
}

async function permissionOn(repo: { owner: string; name: string; installationId: number }, login: string) {
  const token = await installationToken(repo.installationId)
  const found = await maybe(
    github<{ permission: string }>(
      `/repos/${repo.owner}/${repo.name}/collaborators/${encodeURIComponent(login)}/permission`,
      { token },
    ),
  )
  return found?.permission ?? null
}

async function linkedRole(project: ProjectRow, login: string): Promise<GitHubRole | null> {
  const linked = (await linkedRepos(project.id)).filter((repo) => repo.installationId && repo.areas.length)
  const permissions = await Promise.all(
    linked.map(async (repo) => ({
      areas: repo.areas,
      permission: await permissionOn({ ...repo, installationId: repo.installationId! }, login),
    })),
  )
  const areasWith = (allowed: (permission: string | null) => boolean) =>
    permissions.filter(({ permission }) => allowed(permission)).flatMap(({ areas }) => areas)
  const reviews = areasWith((permission) => WRITE.has(permission ?? ""))
  if (reviews.length) return { role: "reviewer", areas: reviews }
  const translates = project.private ? areasWith((permission) => permission === "read") : []
  return translates.length ? { role: "translator", areas: translates } : null
}

async function githubRole(project: ProjectRow, login: string): Promise<GitHubRole | null> {
  const permission = await permissionOn(project, login)
  if (permission && WRITE.has(permission)) return { role: "admin", areas: null }
  if (project.private && permission === "read") return { role: "translator", areas: null }
  return linkedRole(project, login)
}

export async function membershipOf(project: ProjectRow, viewer: Viewer | null) {
  if (!viewer) return null
  const member = await db.query.member.findFirst({
    where: and(eq(schema.member.projectId, project.id), eq(schema.member.userId, viewer.id)),
  })
  if (member && !member.fromGithub) return member
  if (member && Date.now() - (member.checkedAt?.getTime() ?? 0) < RECHECK_MS) return member
  const user = await db.query.user.findFirst({ where: eq(schema.user.id, viewer.id) })
  if (!user?.githubLogin) return member ?? null
  const found = await githubRole(project, user.githubLogin)
  if (!found) {
    if (member)
      await db
        .delete(schema.member)
        .where(and(eq(schema.member.projectId, project.id), eq(schema.member.userId, viewer.id)))
    return null
  }
  const values = { ...found, fromGithub: true, checkedAt: new Date(), languages: null }
  const [saved] = await db
    .insert(schema.member)
    .values({ projectId: project.id, userId: viewer.id, ...values })
    .onConflictDoUpdate({ target: [schema.member.projectId, schema.member.userId], set: values })
    .returning()
  return saved!
}

export type AreaScope = boolean | string[]

export interface Access {
  review: AreaScope
  translate: AreaScope
}

export const allows = (scope: AreaScope, area?: string) =>
  scope === true || (Array.isArray(scope) && (area === undefined || scope.includes(area)))

export function accessFor(
  project: ProjectRow,
  viewer: Viewer | null,
  member: MemberRow | null,
  lang?: string,
): Access {
  if (project.pausedAt) return { review: false, translate: false }
  if (member?.role === "admin") return { review: true, translate: true }
  const scoped: AreaScope =
    !!member &&
    (!member.languages || lang === undefined || member.languages.includes(lang)) &&
    (member.areas ?? true)
  const open = !!viewer && project.whoTranslates === "anyone" && !project.private
  return {
    review: member?.role === "reviewer" && scoped,
    translate: open || scoped,
  }
}

export function abilitiesOf(
  project: ProjectRow,
  viewer: Viewer | null,
  member: MemberRow | null,
  lang?: string,
  area?: string,
): Abilities {
  const access = accessFor(project, viewer, member, lang)
  return {
    admin: member?.role === "admin",
    review: allows(access.review, area),
    translate: allows(access.translate, area),
  }
}

export async function visibleProject(owner: string, name: string, viewer: Viewer | null) {
  const project = await findProject(owner, name)
  const member = await membershipOf(project, viewer)
  if (project.private && !member) fail(404, "There's no such project")
  return { project, member }
}
