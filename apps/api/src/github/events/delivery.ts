import { deliveryOf, recordDelivery } from "../../deliver/deliver.ts"
import { BRANCH, mergeNow, messageOf } from "../../deliver/git.ts"
import { ownersOf } from "../../repos/owners.ts"
import { targetOf } from "../../repos/target.ts"
import { github } from "../api.ts"
import type { Repo } from "../repo.ts"

async function deliveriesOf(repoId: number) {
  const owners = await ownersOf(repoId)
  const found = await Promise.all(
    owners.map(async (owner) => ({ ...owner, delivery: await deliveryOf(owner.project.id, owner.key) })),
  )
  return found.flatMap(({ delivery, ...owner }) => (delivery ? [{ ...owner, delivery }] : []))
}

export async function handlePullRequest(payload: Record<string, any>) {
  const pull = payload.pull_request
  if (payload.action !== "closed" || pull.head.ref !== BRANCH) return
  for (const { project, key, delivery } of await deliveriesOf(payload.repository.id)) {
    if (delivery.pullNumber !== pull.number) continue
    if (pull.merged) await recordDelivery(project.id, key, { mergedAt: new Date(), problem: null })
    else
      await recordDelivery(project.id, key, {
        closedAt: new Date(),
        problem:
          "The translations pull request was closed without merging. Babblebird opens a new one when there are new translations.",
      })
  }
}

async function mergesItself(repo: Repo) {
  const details = await github<{ allow_auto_merge?: boolean }>(`/repos/${repo.owner}/${repo.name}`, {
    token: repo.token,
  })
  return details.allow_auto_merge === true
}

const FAILED = new Set(["failure", "timed_out"])

export async function handleCheckSuite(payload: Record<string, any>) {
  const suite = payload.check_suite
  if (payload.action !== "completed" || suite.head_branch !== BRANCH) return
  for (const { project, key, delivery } of await deliveriesOf(payload.repository.id)) {
    if (!delivery.pullNumber || delivery.mergedAt || delivery.branchSha !== suite.head_sha) continue
    if (FAILED.has(suite.conclusion)) {
      await recordDelivery(project.id, key, { checks: "failed" })
      continue
    }
    if (suite.conclusion !== "success" || delivery.checks === "failed") continue
    await recordDelivery(project.id, key, { checks: "passed" })
    if (project.delivery === "pull") continue
    const repo = await targetOf(project, key)
    if (await mergesItself(repo)) continue
    const message = await messageOf(repo, suite.head_sha)
    if (await mergeNow(repo, delivery.pullNumber, message))
      await recordDelivery(project.id, key, { mergedAt: new Date(), problem: null })
  }
}
