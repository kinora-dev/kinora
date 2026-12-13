<script setup lang="ts">
import type { Component } from 'vue'
import type { ReportOutcome, ReportTrace } from '../lib/report'
import { SegmentedControl } from '@kinora/ui/segmented-control'
import { ArrowRight, CircleAlert, CircleCheck, CircleMinus, CircleX, Loader2 } from '@lucide/vue'
import { computed } from 'vue'
import { useTraceStore } from '../store'
import FilterInput from './FilterInput.vue'

const store = useTraceStore()

const OUTCOMES: Record<ReportOutcome, { label: string, icon: Component, class: string }> = {
  unexpected: { label: 'Failed', icon: CircleX, class: 'text-fail' },
  flaky: { label: 'Flaky', icon: CircleAlert, class: 'text-flaky' },
  expected: { label: 'Passed', icon: CircleCheck, class: 'text-pass' },
  skipped: { label: 'Skipped', icon: CircleMinus, class: 'text-muted-foreground' },
}

const filter = store.reportOutcome
const query = store.reportQuery

const traces = computed(() => store.report.value?.archive.traces ?? [])

const options = computed(() => {
  const byOutcome = (Object.keys(OUTCOMES) as ReportOutcome[])
    .map(value => ({ value, count: traces.value.filter(t => t.outcome === value).length }))
    .filter(({ count }) => count > 0)
    .map(({ value, count }) => ({ value, label: `${OUTCOMES[value].label} ${count}` }))
  return [{ value: 'all', label: `All ${traces.value.length}` }, ...byOutcome]
})

const shown = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/).filter(Boolean)
  return traces.value.filter((trace) => {
    if (filter.value !== 'all' && trace.outcome !== filter.value)
      return false
    const text = [...trace.path, trace.title, trace.file, trace.project].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
})

function details(trace: ReportTrace): string[] {
  return [
    trace.line ? `${trace.file}:${trace.line}` : trace.file,
    trace.project,
    trace.retry ? `retry #${trace.retry}` : '',
    trace.count > 1 ? `trace ${trace.index + 1}/${trace.count}` : '',
  ].filter(Boolean)
}
</script>

<template>
  <div class="min-h-0 overflow-auto px-6 py-8">
    <section class="mx-auto flex max-w-4xl flex-col gap-4" aria-labelledby="report-title">
      <h1 id="report-title" class="text-lg font-semibold tracking-tight">
        {{ traces.length === 1 ? '1 trace' : `${traces.length} traces` }} in this report
      </h1>

      <div v-if="traces.length" class="flex flex-wrap items-center gap-3">
        <SegmentedControl :model-value="filter" :options="options" aria-label="Filter by outcome" @update:model-value="value => (filter = value as ReportOutcome | 'all')" />
        <FilterInput v-model="query" class="h-8 min-w-56 flex-1" placeholder="Filter by title, file or project" />
      </div>

      <p v-if="store.reportError.value" role="alert" class="rounded-md border border-fail/30 bg-fail/5 px-3 py-2 text-sm text-fail">
        {{ store.reportError.value }}
      </p>

      <ul v-if="shown.length" class="divide-y divide-border overflow-hidden rounded-lg border border-border">
        <li v-for="trace in shown" :key="trace.id">
          <button
            type="button"
            data-testid="report-trace"
            class="group flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
            :disabled="!store.report.value?.archive.isAvailable(trace) || !!store.openingReportTrace.value"
            @click="store.openReportTrace(trace)"
          >
            <Loader2 v-if="store.openingReportTrace.value === trace.id" class="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
            <component
              :is="OUTCOMES[trace.outcome].icon"
              v-else
              class="size-4 shrink-0"
              :class="OUTCOMES[trace.outcome].class"
              :aria-label="OUTCOMES[trace.outcome].label"
            />
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="truncate text-sm">
                <span v-for="(part, i) in trace.path" :key="i" class="text-muted-foreground">{{ part }} › </span>
                <span class="font-medium">{{ trace.title }}</span>
              </span>
              <span class="truncate font-mono text-[11px] text-muted-foreground">
                {{ details(trace).join(' · ') }}
                <template v-if="!store.report.value?.archive.isAvailable(trace)"> · not in the ZIP</template>
              </span>
            </span>
            <ArrowRight class="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <p v-else-if="traces.length" class="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        No trace matches this filter.
      </p>
      <p v-else class="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        This report has no traces. Record them with <code class="font-mono text-[13px]">trace: 'retain-on-failure'</code> in your Playwright config.
      </p>

      <p class="text-xs text-pretty text-muted-foreground">
        CI artifacts expire, and with them these traces.
        <a
          class="font-medium text-foreground underline underline-offset-2 hover:text-signal"
          href="https://docs.kinora.dev/guides/reporter/"
          target="_blank"
          rel="noreferrer"
        >The kinora reporter</a>
        keeps every run's traces next to the test's history.
      </p>
    </section>
  </div>
</template>
