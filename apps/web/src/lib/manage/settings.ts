import type { Delivery, DeliveryStatus, Project, WhoTranslates } from "@babblebird/protocol"
import { api } from "#lib/api/client.ts"
import { projectPath } from "#lib/projects/project.svelte.ts"

export const deliveries: { value: Delivery; label: string; text: string }[] = [
  {
    value: "off",
    label: "Don’t send",
    text: "Babblebird reads the repository but never writes to it. Translations made here wait until sending is on.",
  },
  {
    value: "pull",
    label: "A pull request you merge",
    text: "Small batches go to a babblebird/translations branch with one pull request that stays open until you merge it.",
  },
  {
    value: "branch",
    label: "After the checks pass",
    text: "Small batches go to a babblebird/translations branch with a pull request that merges itself once the repository’s checks pass.",
  },
  {
    value: "direct",
    label: "Straight to the default branch",
    text: "Small batches are committed to the default branch. If it’s protected, they go through the translations branch instead.",
  },
]

export const access: { value: WhoTranslates; label: string; text: string }[] = [
  {
    value: "anyone",
    label: "Anyone signed in",
    text: "Everyone with an account can translate. Reviewers you add approve.",
  },
  {
    value: "members",
    label: "Only people you add",
    text: "Everyone else can still suggest translations for your translators to use.",
  },
]

export function saveSettings(project: Project, changes: Partial<Pick<Project, "whoTranslates">>) {
  return api.patch(`${projectPath(project.owner, project.name)}/settings`, changes)
}

export function saveDelivery(project: Project, repo: DeliveryStatus, delivery: Delivery) {
  const base = projectPath(project.owner, project.name)
  return repo.linked
    ? api.patch(`${base}/linked/${repo.owner}/${repo.name}/delivery`, { delivery })
    : api.patch(`${base}/settings`, { delivery })
}
