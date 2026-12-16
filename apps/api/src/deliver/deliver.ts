import { and, eq } from "drizzle-orm"
import { db, type ProjectRow, schema } from "../db/core.ts"
import { GitHubError } from "../github/api.ts"
import { headOf, readPaths } from "../github/repo.ts"
import { deliveriesOn, reportFailure } from "../ops/events.ts"
import { deliverySettings, NotInstalled, sends, type Target, targetOf } from "../repos/target.ts"
import { stringsOf } from "../strings/client.ts"
import { type PendingFile, pathOf, withGenerated } from "./files.ts"
import { BRANCH, closePull, commitFiles, mergeWhenReady, moveBranch, openPull } from "./git.ts"
import { commitMessage } from "./message.ts"

export interface DeliverJob {
  projectId: string
}

type DeliveryRow = typeof schema.delivery.$inferSelect
type Strings = ReturnType<typeof stringsOf>

const CREDIT_WINDOW_MS = 7 * 86_400_000
export const QUIET_MS = 20 * 60_000
export const LONGEST_WAIT_MS = 6 * 3_600_000
const RETRY_MS = 10 * 60_000
const OVERTAKEN =
  "Everything in this pull request was changed or removed in the repository in the meantime, so Babblebird closed it. Translations that differ from the repository are kept as suggestions in Babblebird."

export async function recordDelivery(
  projectId: string,
  repo: string,
  values: Partial<typeof schema.delivery.$inferInsert>,
) {
  await db
    .insert(schema.delivery)
    .values({ projectId, repo, ...values })
    .onConflictDoUpdate({ target: [schema.delivery.projectId, schema.delivery.repo], set: values })
}

function explain(error: unknown) {
  if (error instanceof NotInstalled)
    return `Babblebird isn’t installed on ${error.message}, so its translations wait until it is.`
  if (error instanceof GitHubError && error.status === 403)
    return "GitHub didn’t let Babblebird write to the repository. Check the app’s permissions."
  if (error instanceof GitHubError && error.status === 404)
    return "The repository or its default branch is gone."
  return "Sending didn’t work. Babblebird tries again within ten minutes."
}

async function withdraw(projectId: string, repo: Target, pullNumber: number) {
  if (await closePull(repo, pullNumber, OVERTAKEN))
    await recordDelivery(projectId, repo.key, { pullNumber: null, branchSha: null, problem: null })
}

async function sameAsSent(
  repo: Target,
  previous: DeliveryRow | undefined,
  built: { path: string; content: string }[],
) {
  if (!previous?.branchSha) return false
  const paths = new Set(previous.sentPaths)
  if (paths.size !== built.length || !built.every((file) => paths.has(file.path))) return false
  const sent = await readPaths(
    repo,
    previous.branchSha,
    built.map((file) => file.path),
  )
  return built.every((file) => sent.get(file.path) === file.content)
}

const openPullOf = (previous: DeliveryRow | undefined) =>
  previous?.pullNumber && !previous.mergedAt && !previous.closedAt ? previous.pullNumber : null

function readyAt(files: PendingFile[], sentAt: number) {
  const newest = Math.max(...files.map((file) => file.changed))
  const waitingSince = Math.max(sentAt, Math.min(...files.map((file) => file.since)))
  return Math.min(newest + QUIET_MS, waitingSince + LONGEST_WAIT_MS)
}

async function send(
  project: ProjectRow,
  strings: Strings,
  repo: Target,
  files: PendingFile[],
  previous: DeliveryRow | undefined,
) {
  const open = openPullOf(previous)
  const newest = Math.max(...files.map((file) => file.changed))
  const sentAt = previous?.sentAt?.getTime() ?? 0
  const head = await headOf(repo, repo.branch)
  if (!head) throw new GitHubError(404, repo.branch, "")
  if (open && previous?.baseSha === head && newest <= sentAt) return
  const since = Math.min(...files.map((file) => file.changed))
  const prepared = await strings.build(
    repo.key,
    files,
    await readPaths(repo, head, files.map(pathOf)),
    since - CREDIT_WINDOW_MS,
    project.sourceLang,
  )
  const built = withGenerated(prepared.built, project.generated)
  if (!built.length) {
    if (open) await withdraw(project.id, repo, open)
    return
  }
  if (open && newest <= sentAt && (await sameAsSent(repo, previous, built)))
    return recordDelivery(project.id, repo.key, { baseSha: head })
  const message = await commitMessage(
    files.map((file) => file.lang),
    prepared.translators,
  )
  const commit = await commitFiles(repo, head, built, message)
  if (!commit) return
  const sent = {
    checks: null,
    branchSha: commit,
    sentPaths: built.map((file) => file.path),
    baseSha: head,
    sentAt: new Date(),
    mergedAt: null,
    closedAt: null,
    problem: null,
  }
  if (repo.delivery === "direct" && (await moveBranch(repo, repo.branch, commit, false)))
    return recordDelivery(project.id, repo.key, { ...sent, pullNumber: null, mergedAt: new Date() })
  await moveBranch(repo, BRANCH, commit, true)
  const mergesItself = repo.delivery !== "pull"
  const pull = await openPull(repo, repo.branch, message.split("\n")[0]!, mergesItself)
  await recordDelivery(project.id, repo.key, {
    ...sent,
    pullNumber: pull.number,
    problem:
      repo.delivery === "direct"
        ? "The default branch is protected, so translations go through a pull request."
        : null,
  })
  if (mergesItself && (await mergeWhenReady(repo, pull, message)))
    await recordDelivery(project.id, repo.key, { mergedAt: new Date() })
}

async function deliverTo(
  project: ProjectRow,
  strings: Strings,
  key: string,
  files: PendingFile[],
  previous: DeliveryRow | undefined,
): Promise<number | null> {
  const open = openPullOf(previous)
  const sentAt = previous?.sentAt?.getTime() ?? 0
  try {
    if (!files.length) {
      if (open) await withdraw(project.id, await targetOf(project, key), open)
      return null
    }
    const newest = Math.max(...files.map((file) => file.changed))
    if (previous?.closedAt && newest <= previous.closedAt.getTime()) return null
    const ready = readyAt(files, sentAt)
    if (newest > sentAt && ready > Date.now()) return ready
    await send(project, strings, await targetOf(project, key), files, previous)
    return null
  } catch (error) {
    console.error(error)
    const problem = explain(error)
    await recordDelivery(project.id, key, { problem })
    reportFailure({ kind: "delivery", projectId: project.id, problem, error })
    return Date.now() + RETRY_MS
  }
}

export async function deliver({ projectId }: DeliverJob) {
  const project = await db.query.project.findFirst({ where: eq(schema.project.id, projectId) })
  if (!project || project.state === "removed" || project.pausedAt) return
  const settings = await deliverySettings(project)
  if (![...settings.values()].some(sends)) return
  const strings = stringsOf(project)
  if (!(await deliveriesOn())) return strings.deliverAfter(RETRY_MS)
  const files = await strings.pending()
  const deliveries = await db.query.delivery.findMany({ where: eq(schema.delivery.projectId, project.id) })
  const keys = new Set(
    [...files.map((file) => file.repo), ...deliveries.map((row) => row.repo)].filter((key) =>
      sends(settings.get(key)),
    ),
  )
  const retries: number[] = []
  for (const key of keys) {
    const at = await deliverTo(
      project,
      strings,
      key,
      files.filter((file) => file.repo === key),
      deliveries.find((row) => row.repo === key),
    )
    if (at !== null) retries.push(at)
  }
  if (retries.length) await strings.deliverAfter(Math.max(0, Math.min(...retries) - Date.now()))
}

export function deliveryOf(projectId: string, repo: string) {
  return db.query.delivery.findFirst({
    where: and(eq(schema.delivery.projectId, projectId), eq(schema.delivery.repo, repo)),
  })
}
