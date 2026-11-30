<script setup lang="ts">
import type { TestChange, TestDelta } from '@kinora/core'
import { formatDuration, formatPct, passRate } from '@kinora/core'
import { Separator } from '@kinora/ui/separator'
import { Skeleton } from '@kinora/ui/skeleton'
import { StatBlock } from '@kinora/ui/stat-block'
import { ArrowLeft, ArrowRight } from '@lucide/vue'
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import ErrorState from '@/components/app/ErrorState.vue'
import StatStripSkeleton from '@/components/app/StatStripSkeleton.vue'
import TestStatusBadge from '@/components/viz/TestStatusBadge.vue'
import { useCompareRuns } from '@/composables/queries'
import { formatDateTime } from '@/lib/format'
import { testLabel } from '@/lib/test-display'

const props = defineProps<{ projectId: string }>()
const route = useRoute()

const baseId = computed(() => String(route.query.base ?? ''))
const headId = computed(() => String(route.query.head ?? ''))

const { state: cmp, isLoading, error, execute: retry } = useCompareRuns(props.projectId, baseId.value, headId.value)
const projectName = computed(() => cmp.value?.project.name ?? props.projectId)

// Groups shown, in priority order. `unchanged` is hidden, except for the tests slower than usual.
const GROUPS: { key: TestChange | 'slower', label: string, tone: string }[] = [
  { key: 'broken', label: 'Broken', tone: 'text-fail' },
  { key: 'fixed', label: 'Fixed', tone: 'text-pass' },
  { key: 'newly-flaky', label: 'Newly flaky', tone: 'text-flaky' },
  { key: 'still-failing', label: 'Still failing', tone: 'text-fail' },
  { key: 'slower', label: 'Slower than usual', tone: 'text-flaky' },
  { key: 'added', label: 'Added', tone: 'text-muted-foreground' },
  { key: 'removed', label: 'Removed', tone: 'text-muted-foreground' },
]

type Row = TestDelta & { note?: string }

const groups = computed(() => {
  // Against the test's usual time, not the base run's alone: one run's time is too noisy to tell.
  const notes = new Map((cmp.value?.slower ?? []).map(s => [s.testKey, `${formatDuration(s.duration)}, usually ${formatDuration(s.usual)}`]))
  const tests: Row[] = (cmp.value?.tests ?? []).map(t => notes.has(t.testKey) ? { ...t, note: notes.get(t.testKey) } : t)
  // A slower test that changed status shows in that status' group, with its note.
  return GROUPS.map(g => ({ ...g, tests: tests.filter(t => g.key === 'slower' ? t.change === 'unchanged' && t.note : t.change === g.key) }))
    .filter(g => g.tests.length)
})

const noChanges = computed(() => !isLoading.value && !error.value && cmp.value && !groups.value.length)

const basePass = computed(() => (cmp.value ? passRate(cmp.value.base.counts) : 0))
const headPass = computed(() => (cmp.value ? passRate(cmp.value.head.counts) : 0))
const passDelta = computed(() => headPass.value - basePass.value)

function shortId(id: string): string {
  return id.slice(0, 8)
}
</script>

<template>
  <div class="flex flex-col gap-8">
    <RouterLink
      :to="{ name: 'project', params: { projectId } }"
      class="flex w-fit items-center gap-1.5 font-mono text-xs text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft class="size-3.5" /> {{ projectName }}
    </RouterLink>

    <ErrorState v-if="error" :error="error" @retry="retry()" />
    <template v-else-if="isLoading || !cmp">
      <div class="flex flex-col gap-6">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">
            Run comparison
          </h1>
          <Skeleton class="mt-1 h-4 w-80" />
        </div>
        <StatStripSkeleton :count="4" />
      </div>
      <Skeleton class="h-64 rounded-xl" />
    </template>

    <template v-else>
      <!-- Header -->
      <div class="flex flex-col gap-6">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">
            Run comparison
          </h1>
          <div class="mt-1 flex items-center gap-2 font-mono text-xs text-muted-foreground">
            <span>{{ shortId(cmp.base.runId) }} · {{ formatDateTime(cmp.base.startedAt) }}</span>
            <ArrowRight class="size-3" />
            <span>{{ shortId(cmp.head.runId) }} · {{ formatDateTime(cmp.head.startedAt) }}</span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-x-10 gap-y-4 rounded-lg border border-border/70 bg-card/80 px-6 py-5">
          <StatBlock
            label="Pass rate"
            :value="`${formatPct(basePass)} → ${formatPct(headPass)}`"
            :tone="passDelta < 0 ? 'fail' : passDelta > 0 ? 'pass' : 'default'"
          />
          <Separator orientation="vertical" class="h-10" />
          <StatBlock label="Failed" :value="`${cmp.base.counts.unexpected} → ${cmp.head.counts.unexpected}`" :tone="cmp.head.counts.unexpected > cmp.base.counts.unexpected ? 'fail' : 'default'" />
          <Separator orientation="vertical" class="h-10" />
          <StatBlock label="Flaky" :value="`${cmp.base.counts.flaky} → ${cmp.head.counts.flaky}`" :tone="cmp.head.counts.flaky > cmp.base.counts.flaky ? 'flaky' : 'default'" />
          <Separator orientation="vertical" class="h-10" />
          <StatBlock label="Total" :value="`${cmp.base.counts.total} → ${cmp.head.counts.total}`" />
        </div>
      </div>

      <div v-if="noChanges" class="py-12 text-center font-mono text-sm text-pass">
        No changes between these runs.
      </div>

      <!-- Grouped diffs -->
      <div v-for="g in groups" :key="g.key" class="flex flex-col gap-2">
        <h2 class="font-mono text-[10px] uppercase tracking-wider" :class="g.tone">
          {{ g.label }} ({{ g.tests.length }})
        </h2>
        <RouterLink
          v-for="t in g.tests"
          :key="t.testKey"
          :to="{ name: 'test', params: { projectId }, query: { key: t.testKey } }"
          class="flex flex-col items-start gap-3 rounded-lg border border-border/70 bg-card/80 px-4 py-3 transition-colors hover:border-border sm:flex-row sm:items-center sm:justify-between sm:gap-4"
        >
          <div class="min-w-0 max-w-full">
            <div class="truncate text-sm font-medium">
              {{ testLabel(t) }}
            </div>
            <div class="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {{ t.file }} · {{ t.projectName }}
            </div>
          </div>
          <div class="flex w-full shrink-0 items-center justify-between gap-3 sm:w-auto sm:justify-end">
            <div class="flex items-center gap-1.5">
              <TestStatusBadge v-if="t.baseStatus" :status="t.baseStatus" />
              <span v-else class="font-mono text-[11px] text-muted-foreground">-</span>
              <ArrowRight class="size-3 text-muted-foreground" />
              <TestStatusBadge v-if="t.headStatus" :status="t.headStatus" />
              <span v-else class="font-mono text-[11px] text-muted-foreground">-</span>
            </div>
            <span v-if="t.note" class="text-right font-mono text-[11px] tabular-nums text-flaky">{{ t.note }}</span>
          </div>
        </RouterLink>
      </div>
    </template>
  </div>
</template>
