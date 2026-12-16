import type { DeliveryStatus } from "@babblebird/protocol"
import { eq } from "drizzle-orm"
import { Hono } from "hono"
import { maybeSignedIn, type ViewerVars } from "../auth/session.ts"
import { db, schema } from "../db/core.ts"
import { installationToken } from "../github/app.ts"
import { fail } from "../lib/http.ts"
import { linkedRepos } from "../repos/target.ts"
import { query, stringsOf } from "../strings/client.ts"
import { scan } from "../sync/jobs.ts"
import { MAIN_REPO } from "../sync/layout/config.ts"
import { abilitiesOf, PAUSED, visibleProject } from "./access.ts"

export const manageRoutes = new Hono<ViewerVars>()
manageRoutes.use(maybeSignedIn)

const HISTORY = 30

export async function asAdmin(owner: string, name: string, viewer: ViewerVars["Variables"]["viewer"]) {
  const found = await visibleProject(owner, name, viewer)
  if (!abilitiesOf(found.project, viewer, found.member).admin)
    fail(403, "Only the project's maintainers can do this")
  return found.project
}

manageRoutes.post("/:owner/:name/sync", async (c) => {
  const project = await asAdmin(c.req.param("owner"), c.req.param("name"), c.get("viewer"))
  if (project.pausedAt) fail(409, PAUSED)
  await installationToken(project.installationId).catch(() =>
    fail(409, "Babblebird isn't installed on this repository any more. Add it on GitHub again to reconnect."),
  )
  await scan(project.id, {}, { reason: "manual", by: c.get("viewer")?.name ?? null })
  return c.body(null, 202)
})

manageRoutes.get("/:owner/:name/history", async (c) => {
  const project = await asAdmin(c.req.param("owner"), c.req.param("name"), c.get("viewer"))
  const rows = await query<{ id: number; detail: string; at: number }>(
    project,
    `SELECT id, detail, at FROM activity WHERE kind = 'synced' ORDER BY id DESC LIMIT ${HISTORY}`,
  )
  return c.json(rows.map((row) => ({ id: row.id, at: row.at, ...JSON.parse(row.detail) })))
})

manageRoutes.get("/:owner/:name/delivery", async (c) => {
  const project = await asAdmin(c.req.param("owner"), c.req.param("name"), c.get("viewer"))
  const [deliveries, linked, pending] = await Promise.all([
    db.query.delivery.findMany({ where: eq(schema.delivery.projectId, project.id) }),
    linkedRepos(project.id),
    query<{ repo: string; files: number }>(
      project,
      "SELECT f.repo, count(*) files FROM pending p JOIN file f ON f.id = p.file_id GROUP BY f.repo",
    ),
  ])
  const repos = [
    { repo: MAIN_REPO, owner: project.owner, name: project.name, delivery: project.delivery },
    ...linked,
  ]
  return c.json(
    repos.map(({ repo, owner, name, delivery: chosen }): DeliveryStatus => {
      const delivery = deliveries.find((row) => row.repo === repo)
      return {
        owner,
        name,
        linked: repo !== MAIN_REPO,
        delivery: chosen,
        waitingFiles: pending.find((row) => row.repo === repo)?.files ?? 0,
        pullNumber: delivery?.pullNumber ?? null,
        sentAt: delivery?.sentAt?.getTime() ?? null,
        mergedAt: delivery?.mergedAt?.getTime() ?? null,
        closedAt: delivery?.closedAt?.getTime() ?? null,
        checks: delivery?.checks ?? null,
        problem: delivery?.problem ?? null,
      }
    }),
  )
})

manageRoutes.delete("/:owner/:name", async (c) => {
  const project = await asAdmin(c.req.param("owner"), c.req.param("name"), c.get("viewer"))
  await db.update(schema.project).set({ state: "removed" }).where(eq(schema.project.id, project.id))
  await stringsOf(project).republish()
  return c.body(null, 204)
})
