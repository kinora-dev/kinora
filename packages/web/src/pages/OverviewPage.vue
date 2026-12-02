<script setup lang="ts">
import {
  denom,
  formatPct,
  latestRun,
  runHealth,
} from '@kinora/core'
import { Button } from '@kinora/ui/button'
import { Separator } from '@kinora/ui/separator'
import { Skeleton } from '@kinora/ui/skeleton'
import { StatBlock } from '@kinora/ui/stat-block'
import { Loader2 } from '@lucide/vue'
import { useDocumentVisibility, useIntervalFn } from '@vueuse/core'
import { useRouteQuery } from '@vueuse/router'
import { computed, watch } from 'vue'
import ErrorState from '@/components/app/ErrorState.vue'
import StatStripSkeleton from '@/components/app/StatStripSkeleton.vue'
import FilterCombobox from '@/components/FilterCombobox.vue'
import FailureInbox from '@/components/project/FailureInbox.vue'
import OverviewEmpty from '@/components/project/OverviewEmpty.vue'
import OverviewNoRecentRuns from '@/components/project/OverviewNoRecentRuns.vue'
import ProjectCard from '@/components/project/ProjectCard.vue'
import { useOverview } from '@/composables/queries'

const branch = useRouteQuery('branch', 'all')
const tag = useRouteQuery('tag', 'all')

const { state: overview, isLoading, error, execute: retry } = useOverview(
  () => (branch.value === 'all' ? undefined : branch.value),
  () => (tag.value === 'all' ? undefined : tag.value),
)
const loading = computed(() => isLoading.value && !overview.value)

const projects = computed(() => overview.value?.projects ?? [])
const branches = computed(() => overview.value?.branches ?? [])
const tags = computed(() => overview.value?.tags ?? [])

const hasFilters = computed(() => branch.value !== 'all' || tag.value !== 'all')

function clearFilters() {
  branch.value = 'all'
  tag.value = 'all'
}

const displayProjects = computed(() => projects.value.filter(p => p.runCount > 0))

// The empty states say they are awaiting a run, so it must show up without a reload.
const AWAIT_POLL_MS = 5000
const visibility = useDocumentVisibility()
const awaitingFirstRun = computed(() => !loading.value && !error.value && !displayProjects.value.length && !hasFilters.value && visibility.value === 'visible')
const { pause, resume } = useIntervalFn(() => {
  if (!isLoading.value)
    void retry()
}, AWAIT_POLL_MS, { immediate: false })
watch(awaitingFirstRun, (on, was) => {
  if (!on)
    return pause()
  // Back on the tab after starting a CI run elsewhere: check right away.
  if (was === false)
    void retry()
  resume()
}, { immediate: true })

const stats = computed(() => {
  const latest = displayProjects.value.map(latestRun).filter(r => r != null)
  let pass = 0
  let total = 0
  let tests = 0
  let failing = 0
  for (const r of latest) {
    pass += r.counts.expected + r.counts.flaky
    total += denom(r.counts)
    tests += r.counts.total
    if (runHealth(r.counts) === 'failing')
      failing++
  }
  const runs = displayProjects.value.reduce((s, p) => s + p.runCount, 0)
  return {
    projects: displayProjects.value.length,
    runs,
    tests,
    failing,
    passRate: total === 0 ? 1 : pass / total,
  }
})
</script>

<template>
  <div class="flex flex-col gap-8">
    <!-- Page header (hidden on a brand-new account so the empty state stands alone) -->
    <div v-if="loading || error || projects.length" class="flex flex-col gap-6">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">
            Test runs overview
          </h1>
          <p class="mt-1 text-sm text-muted-foreground">
            Test run history across every project, one strip per run.
          </p>
        </div>

        <!-- Filters -->
        <div v-if="!loading" class="flex items-center gap-2" :aria-busy="isLoading">
          <Loader2 v-if="isLoading" class="size-4 animate-spin text-muted-foreground" />
          <!-- Clear sits left so the comboboxes (right-aligned) don't shift when it toggles. -->
          <Button v-if="hasFilters" variant="ghost" size="sm" class="h-9 font-mono text-xs" @click="clearFilters">
            Clear
          </Button>

          <FilterCombobox
            v-if="branches.length > 1"
            v-model="branch"
            :options="branches"
            all-label="All branches"
            search-placeholder="Search branch..."
            trigger-class="w-44"
          />

          <FilterCombobox
            v-if="tags.length > 1"
            v-model="tag"
            :options="tags"
            all-label="All tags"
            search-placeholder="Search tag..."
            trigger-class="w-40"
          />
        </div>
      </div>

      <StatStripSkeleton v-if="loading && !error" :count="5" />
      <div
        v-else-if="!error && projects.length"
        class="flex flex-wrap items-center gap-x-10 gap-y-4 rounded-lg border border-border/70 bg-card/80 px-6 py-5"
      >
        <StatBlock label="Projects" :value="stats.projects" />
        <Separator orientation="vertical" class="h-10" />
        <StatBlock
          label="Global pass rate"
          :value="formatPct(stats.passRate)"
        />
        <Separator orientation="vertical" class="h-10" />
        <StatBlock :label="tag === 'all' ? 'Tests / latest' : `${tag} / latest`" :value="stats.tests" />
        <Separator orientation="vertical" class="h-10" />
        <StatBlock label="Total runs" :value="stats.runs" />
        <Separator orientation="vertical" class="h-10" />
        <StatBlock label="Failing now" :value="stats.failing" :tone="stats.failing > 0 ? 'fail' : 'pass'" />
      </div>
    </div>

    <!-- Mounted while the overview loads so both fetch in parallel and the grid doesn't jump down later. -->
    <FailureInbox v-if="!error && (loading || displayProjects.length)" />

    <!-- Error -->
    <ErrorState v-if="error" :error="error" @retry="retry()" />

    <!-- Loading -->
    <div v-else-if="loading" class="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      <Skeleton v-for="i in 6" :key="i" class="h-54 rounded-xl" />
    </div>

    <!-- Brand-new account: no projects reporting at all -->
    <OverviewEmpty v-else-if="!projects.length" />

    <!-- Projects exist but retention deleted all their runs -->
    <OverviewNoRecentRuns v-else-if="!displayProjects.length && !hasFilters" :project-names="projects.map(p => p.name)" />

    <!-- Projects exist but the active filters hide them all -->
    <div
      v-else-if="!displayProjects.length"
      class="py-16 text-center font-mono text-sm text-muted-foreground"
    >
      No runs match these filters.
    </div>

    <!-- Grid -->
    <div v-else class="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      <ProjectCard v-for="p in displayProjects" :key="p.id" :project="p" />
    </div>
  </div>
</template>
