<script lang="ts">
  import type { Delivery, DeliveryStatus, Project } from "@babblebird/protocol"
  import { resource } from "#lib/api/resource.svelte.ts"
  import { deliveries, saveDelivery } from "#lib/manage/settings.ts"
  import { projectPath } from "#lib/projects/project.svelte.ts"
  import Choices from "#lib/ui/fields/Choices.svelte"
  import Dialog from "#lib/ui/overlay/Dialog.svelte"
  import { toasts } from "#lib/ui/overlay/toasts.svelte.ts"
  import Section from "./Section.svelte"

  let { project, onchange }: { project: Project; onchange: () => void } = $props()
  const status = $derived(resource<DeliveryStatus[]>(`${projectPath(project.owner, project.name)}/delivery`))
  const loading: DeliveryStatus = $derived({
    owner: project.owner,
    name: project.name,
    linked: false,
    delivery: project.delivery,
    waitingFiles: 0,
    pullNumber: null,
    sentAt: null,
    mergedAt: null,
    closedAt: null,
    checks: null,
    problem: null,
  })
  const repos = $derived(status.data ?? [loading])
  let editing = $state<DeliveryStatus | null>(null)
  let open = $state(false)
  let chosen = $state<Delivery>("off")
  let saving = $state(false)
  const startsSending = $derived(editing?.delivery === "off" && chosen !== "off")

  const labelOf = (delivery: Delivery) => deliveries.find((option) => option.value === delivery)!.label

  function pullState(state: DeliveryStatus) {
    if (state.checks === "failed") return "failed the repository’s checks"
    if (state.delivery !== "pull") return "is waiting for the checks"
    return state.checks === "passed" ? "passed the checks and is ready to merge" : "is open for you to merge"
  }

  function edit(state: DeliveryStatus) {
    editing = state
    chosen = state.delivery
    open = true
  }

  async function save() {
    saving = true
    try {
      await saveDelivery(project, editing!, chosen)
      open = false
      status.refresh()
      onchange()
    } catch (error) {
      toasts.error(error)
    }
    saving = false
  }
</script>

<Section title="Sending translations back" text="How translations made here reach {project.name}.">
  <div class="space-y-6">
    {#each repos as state (state.name)}
      {@const repo = `${state.owner}/${state.name}`}
      <div>
        {#if repos.length > 1}<p class="text-body text-ink-soft">{repo}</p>{/if}
        <p class="text-[16px] font-medium">{labelOf(state.delivery)}</p>
        {#if state.problem}
          <p class="mt-1 max-w-md text-body leading-relaxed text-caution">{state.problem}</p>
        {:else if state.delivery !== "off" && state.pullNumber && !state.mergedAt}
          <p class="mt-1 text-body {state.checks === 'failed' ? 'text-caution' : 'text-ink-soft'}">
            <a href="https://github.com/{repo}/pull/{state.pullNumber}" class="link">Pull request #{state.pullNumber}</a>
            {pullState(state)}
          </p>
        {:else if state.waitingFiles}
          <p class="mt-1 text-body text-ink-soft">{state.waitingFiles === 1 ? "1 file is" : `${state.waitingFiles} files are`} waiting to be sent</p>
        {:else if state.mergedAt}
          <p class="mt-1 text-body text-ink-soft">Everything is in the repository</p>
        {/if}
        <button type="button" class="button button-sm button-quiet mt-3" onclick={() => edit(state)}>Change</button>
      </div>
    {/each}
  </div>
</Section>

<Dialog bind:open class="max-w-lg">
  <h2 class="text-[20px] font-semibold">{repos.length > 1 && editing ? `Sending translations to ${editing.owner}/${editing.name}` : "Sending translations back"}</h2>
  <div class="mt-5"><Choices bind:value={chosen} options={deliveries} label="Sending translations back" /></div>
  {#if startsSending && editing}
    <p class="mt-5 text-[14px] leading-relaxed text-caution">
      Babblebird starts writing to {editing.owner}/{editing.name}. Turn off other tools that edit these files first.
    </p>
  {/if}
  {#snippet actions()}
    <button type="button" class="button button-quiet" data-dismiss onclick={() => (open = false)}>Cancel</button>
    <button type="button" class="button button-primary" disabled={saving || chosen === editing?.delivery} onclick={save}>{startsSending ? "Start sending" : "Save"}</button>
  {/snippet}
</Dialog>
