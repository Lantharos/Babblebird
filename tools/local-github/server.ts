import { parseArgs } from "node:util"
import { blame } from "./blame.ts"
import { Git, repoIdOf } from "./git.ts"
import { autoMerge, writeRoutes } from "./writes.ts"

const { values } = parseArgs({
  options: {
    repo: { type: "string", multiple: true },
    owner: { type: "string", default: "Lantharos" },
    name: { type: "string", default: "Luft" },
    login: { type: "string", default: "kristof" },
    port: { type: "string", default: "8790" },
    checks: { type: "boolean", default: false },
    uninstalled: { type: "string", multiple: true, default: [] },
    writer: { type: "string", multiple: true, default: [] },
  },
})

type Handler = (match: RegExpExecArray, request: Request, url: URL) => Response | Promise<Response>

interface Served {
  owner: string
  name: string
  git: Git
}

const served = new Map<string, Served>(
  values.repo!.map((spec) => {
    const [fullName, dir] = spec.includes("=") ? spec.split("=") : [`${values.owner}/${values.name}`, spec]
    const [owner, name] = fullName!.split("/") as [string, string]
    return [fullName!.toLowerCase(), { owner, name, git: new Git(dir!) }]
  }),
)
const uninstalled = new Set(values.uninstalled!.map((fullName) => fullName.toLowerCase()))
const writers = new Set(values.writer!.map((writer) => writer.toLowerCase()))

const json = (data: unknown, status = 200) => Response.json(data, { status })

function graphql(git: Git, query: string, variables: Record<string, string>) {
  const blobs = [...query.matchAll(/(b\d+): object\(oid: "([0-9a-f]{40})"\)/g)]
  if (blobs.length) {
    const found = git.blobs(blobs.map((match) => match[2]!))
    return {
      repository: Object.fromEntries(
        blobs.map(([, alias, sha]) => [
          alias,
          { text: found.get(sha!)?.toString("utf8") ?? null, isTruncated: false },
        ]),
      ),
    }
  }
  const paths = [...query.matchAll(/(b\d+): object\(expression: ("(?:[^"\\]|\\.)*")\)/g)]
  if (paths.length) {
    const show = (expression: string) => {
      const result = Bun.spawnSync(["git", "-C", git.dir, "show", expression])
      return result.exitCode === 0 ? { text: result.stdout.toString() } : null
    }
    return {
      repository: Object.fromEntries(
        paths.map(([, alias, expression]) => [alias, show(JSON.parse(expression!))]),
      ),
    }
  }
  const blames = [...query.matchAll(/(f\d+): blame\(path: ("(?:[^"\\]|\\.)*")\)/g)]
  return {
    repository: {
      object: Object.fromEntries(
        blames.map(([, alias, path]) => [alias, blame(git, variables.sha!, JSON.parse(path!))]),
      ),
    },
  }
}

function repoRoutes({ owner, name, git }: Served): [RegExp, string, Handler][] {
  const prefix = `/repos/${owner}/${name}`
  const fullName = `${owner}/${name}`.toLowerCase()
  return [
    [
      new RegExp(`^${prefix}$`),
      "GET",
      () =>
        json({
          id: repoIdOf(fullName),
          name,
          private: false,
          description: "Local copy",
          default_branch: "main",
          allow_auto_merge: values.checks,
          owner: { login: owner },
        }),
    ],
    [
      new RegExp(`^${prefix}/installation$`),
      "GET",
      () =>
        uninstalled.has(fullName)
          ? json({ message: "Not Found" }, 404)
          : json({ id: 1, permissions: { contents: "write", pull_requests: "write" } }),
    ],
    [
      new RegExp(`^${prefix}/branches/([^/]+)$`),
      "GET",
      (match) => json({ commit: { sha: git.resolve(decodeURIComponent(match[1]!)) } }),
    ],
    [
      new RegExp(`^${prefix}/collaborators/([^/]+)/permission$`),
      "GET",
      (match) =>
        json({
          permission:
            match[1] === values.login
              ? "admin"
              : writers.has(`${fullName}:${match[1]}`.toLowerCase())
                ? "write"
                : "read",
        }),
    ],
    [
      new RegExp(`^${prefix}/git/trees/([0-9a-f]{40})$`),
      "GET",
      (match) => json({ sha: match[1], truncated: false, tree: git.tree(match[1]!) }),
    ],
    [
      new RegExp(`^${prefix}/git/blobs/([0-9a-f]{40})$`),
      "GET",
      (match) => new Response(git.blobs([match[1]!]).get(match[1]!)),
    ],
    ...writeRoutes(prefix, git),
  ]
}

const routes: [RegExp, string, Handler][] = [
  [
    /^\/app\/installations\/(\d+)\/access_tokens$/,
    "POST",
    () =>
      json({ token: "local-installation-token", expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
  ],
  [/^\/user$/, "GET", () => json({ id: 1, login: values.login })],
  [
    /^\/_local\/install\/([^/]+\/[^/]+)$/,
    "POST",
    (match) => {
      uninstalled.delete(match[1]!.toLowerCase())
      return json({})
    },
  ],
  [
    /^\/graphql$/,
    "POST",
    async (_, request) => {
      const { query, variables } = (await request.json()) as {
        query: string
        variables: Record<string, string>
      }
      if (query.includes("enablePullRequestAutoMerge")) return json(autoMerge(values.checks!))
      const repo = served.get(`${variables.owner}/${variables.name}`.toLowerCase())
      if (!repo) return json({ data: { repository: null } })
      return json({ data: graphql(repo.git, query, variables) })
    },
  ],
  ...[...served.values()].flatMap(repoRoutes),
]

function canonical(path: string) {
  const match = /^\/repos\/([^/]+)\/([^/]+)/.exec(path)
  const repo = match && served.get(`${match[1]}/${match[2]}`.toLowerCase())
  return repo ? `/repos/${repo.owner}/${repo.name}${path.slice(match[0].length)}` : path
}

Bun.serve({
  port: Number(values.port),
  idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url)
    const path = canonical(url.pathname)
    for (const [pattern, method, handle] of routes) {
      const match = pattern.exec(path)
      if (match && request.method === method) return handle(match, request, url)
    }
    console.log("unhandled", request.method, url.pathname)
    return json({ message: "Not Found" }, 404)
  },
})

for (const [fullName, { git }] of served)
  console.log(
    `Serving ${git.dir} as ${fullName}${uninstalled.has(fullName) ? " (app not installed)" : ""} on http://localhost:${values.port}`,
  )
