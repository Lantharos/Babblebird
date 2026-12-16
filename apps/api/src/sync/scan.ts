import { eq } from "drizzle-orm"
import { db, type ProjectRow, schema } from "../db/core.ts"
import { GitHubError } from "../github/api.ts"
import { headOf, readBlobs, readTree, type TreeEntry } from "../github/repo.ts"
import { reportFailure } from "../ops/events.ts"
import { claimLinked, type LinkedName, locateLinked, settleLinked } from "../repos/linked.ts"
import { mainTarget, type Target } from "../repos/target.ts"
import { stringsOf } from "../strings/client.ts"
import { changedGlossaries, glossaryPattern } from "./import/glossary.ts"
import { storeIcon, storeIcons } from "./import/icons.ts"
import { type AreaBlob, areaJobs, type SyncJob, sendJobs } from "./jobs.ts"
import { CONFIG_PATH, type Config, linkedRepos, MAIN_REPO, readConfig } from "./layout/config.ts"
import {
  type DetectedArea,
  detectAreas,
  LAYOUT_VERSION,
  localeFiles,
  manifestOwner,
  projectIcon,
  type RepoTree,
} from "./layout/detect.ts"
import { type Manifest, readManifest } from "./layout/manifests.ts"
import { fileKey } from "./layout/save.ts"

type ScanJob = Extract<SyncJob, { kind: "scan" }>

interface ReadRepo extends RepoTree {
  target: Target
  head: string
}

async function headAt(target: Target, given: string | undefined) {
  const head = given ?? (await headOf(target, target.branch))
  if (!head) throw new GitHubError(404, target.branch, "")
  return head
}

async function configAt(target: Target, tree: TreeEntry[]) {
  const entry = tree.find((candidate) => candidate.path === CONFIG_PATH)
  return readConfig(entry && (await readBlobs(target, [entry])).get(entry.sha))
}

async function manifestsOf(target: Target, tree: TreeEntry[], config: Config) {
  const byPath = new Map(tree.map((entry) => [entry.path, entry]))
  const paths = new Set(byPath.keys())
  const owners = new Set(
    localeFiles(tree, config)
      .map((file) => manifestOwner(file.pattern, paths))
      .filter((owner) => owner !== null),
  )
  const entries = [...owners].map((path) => byPath.get(path)!)
  const texts = await readBlobs(target, entries)
  return new Map<string, Manifest>(
    entries.map((entry) => [
      entry.path,
      readManifest(entry.path, texts.get(entry.sha)!, (path) => paths.has(path)),
    ]),
  )
}

async function readLinked(project: ProjectRow, linked: LinkedName, job: ScanJob, config: Config) {
  const { key } = linked
  const located = await locateLinked(project, linked)
  if (!located.target) return { key, problem: located.problem, read: null }
  const { target } = located
  const head = await headAt(target, job.heads[key])
  const tree = await readTree(target, head)
  const read: ReadRepo = { target, head, tree, manifests: await manifestsOf(target, tree, config) }
  return { key, problem: located.problem, read }
}

function changedBlobs(
  area: DetectedArea,
  files: Map<string, number>,
  known: Map<string, string>,
): AreaBlob[] {
  return (area.files ?? []).flatMap((file) => {
    const fileId = files.get(fileKey(area.repo, file.pattern))!
    return [...file.langs].flatMap(([lang, entry]) =>
      known.get(`${fileId}:${lang}`) === entry.sha
        ? []
        : [
            {
              fileId,
              lang,
              sha: entry.sha,
              path: entry.path,
              size: entry.size,
              fresh: !known.has(`${fileId}:${lang}`),
            },
          ],
    )
  })
}

function triggeredBy(job: ScanJob, reads: Map<string, ReadRepo>) {
  const [key = MAIN_REPO] = Object.keys(job.heads)
  const read = reads.get(key) ?? reads.get(MAIN_REPO)!
  return {
    sha: read.head,
    repo: read.target.key === MAIN_REPO ? null : `${read.target.owner}/${read.target.name}`,
  }
}

export async function scanProject(job: ScanJob) {
  const project = await db.query.project.findFirst({ where: eq(schema.project.id, job.projectId) })
  if (!project || project.state === "removed" || project.pausedAt) return null
  const strings = stringsOf(project)
  try {
    const main = await mainTarget(project)
    const mainHead = await headAt(main, job.heads[MAIN_REPO])
    const tree = await readTree(main, mainHead)
    const config = await configAt(main, tree)
    const names = linkedRepos(config)
    await claimLinked(project.id, names)
    const linked = await Promise.all(names.map((name) => readLinked(project, name, job, config)))
    const reads = new Map<string, ReadRepo>([
      [MAIN_REPO, { target: main, head: mainHead, tree, manifests: await manifestsOf(main, tree, config) }],
      ...linked.flatMap(({ key, read }) => (read ? [[key, read] as const] : [])),
    ])
    const areas = detectAreas(reads, config)
    const glossaryAt = glossaryPattern(tree, config)
    const saved = await strings.applyLayout({ areas, sourceLang: config.source, glossaryPattern: glossaryAt })
    const areaRepos = new Map(areas.map((area) => [saved.areas.get(area.slug), area.repo]))
    const icons = (
      await Promise.all(
        [...reads].map(([key, read]) =>
          storeIcons(
            read.target,
            saved.icons.filter((icon) => areaRepos.get(icon.areaId) === key),
          ),
        ),
      )
    ).flat()
    const iconEntry = projectIcon(tree, config)
    const icon = iconEntry ? await storeIcon(main, iconEntry) : null
    const glossaries =
      glossaryAt && saved.glossary
        ? await changedGlossaries(main, tree, glossaryAt, saved.glossary, config.source)
        : []
    const vanished = [...saved.known.keys()]
      .filter((key) => !saved.present.has(key))
      .map((key) => {
        const [fileId, lang] = key.split(":") as [string, string]
        return [Number(fileId), lang] as [number, string]
      })
    const fresh = saved.known.size === 0
    const jobs = areas.flatMap((area) => {
      const blobs = changedBlobs(area, saved.files, saved.known)
      const areaId = saved.areas.get(area.slug)!
      const sha = reads.get(area.repo)?.head ?? ""
      return blobs.length
        ? areaJobs(
            { kind: "area", projectId: project.id, areaId, repo: area.repo, sha, credit: job.credit },
            blobs,
          )
        : []
    })
    const blobCount = jobs.reduce((sum, job) => sum + (job.kind === "area" ? job.blobs.length : 0), 0)
    const importing = fresh && blobCount > 0
    if (importing)
      await db
        .update(schema.project)
        .set({ state: "scanning", importTotal: blobCount, importDone: 0, importStartedAt: new Date() })
        .where(eq(schema.project.id, project.id))
    const allBlobs = jobs.flatMap((queued) => (queued.kind === "area" ? queued.blobs : []))
    const sourceFiles = allBlobs.filter((blob) => blob.lang === config.source).length
    const translationLangs = [
      ...new Set(allBlobs.filter((blob) => blob.lang !== config.source).map((blob) => blob.lang)),
    ]
    const usage = await strings.finishScan({
      icons,
      glossary: saved.glossary && { fileId: saved.glossary.fileId, entries: glossaries },
      vanished,
      synced: JSON.stringify({
        ...triggeredBy(job, reads),
        reason: job.reason,
        message: job.message,
        by: job.by,
        sourceFiles,
        translationFiles: allBlobs.length - sourceFiles,
        languages: translationLangs,
        areas: areas.length,
      }),
      recount: [...saved.recount],
    })
    await sendJobs(jobs)
    for (const { key, problem, read } of linked)
      await settleLinked(project.id, key, {
        problem,
        areas: areas.filter((area) => area.repo === key).map((area) => area.slug),
        ...(read && { headSha: read.head }),
      })
    const languages = [...new Set([...saved.present].map((key) => key.slice(key.indexOf(":") + 1)))]
      .filter((lang) => lang !== config.source)
      .sort()
    await db
      .update(schema.project)
      .set({
        ...(!importing && { state: areas.length ? ("ready" as const) : ("empty" as const) }),
        problem: config.problem,
        headSha: mainHead,
        syncedAt: new Date(),
        sourceLang: config.source,
        languages,
        generated: config.generated,
        icon,
        layoutVersion: LAYOUT_VERSION,
      })
      .where(eq(schema.project.id, project.id))
    return usage
  } catch (error) {
    const problem = (error as Error).message
    await db.update(schema.project).set({ state: "failed", problem }).where(eq(schema.project.id, project.id))
    reportFailure({ kind: "sync", projectId: project.id, problem, error })
    throw error
  }
}
