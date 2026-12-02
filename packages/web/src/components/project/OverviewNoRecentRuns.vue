<script setup lang="ts">
import { Button } from '@kinora/ui/button'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { useBilling } from '@/composables/useBilling'

// Projects exist but retention deleted every run: say so instead of blaming filters.
const props = defineProps<{ projectNames: string[] }>()

const { summary } = useBilling()
const days = computed(() => summary.value?.retentionDays ?? null)
const names = computed(() => props.projectNames.join(', '))
</script>

<template>
  <div class="mx-auto w-full max-w-2xl py-10">
    <div class="rounded-xl border border-border bg-card/60 p-7 shadow-xl backdrop-blur-sm sm:p-9">
      <div class="flex items-center gap-2.5">
        <span
          class="size-2.5 rounded-full bg-signal"
          style="animation: rec-pulse 2s ease-in-out infinite"
          aria-hidden="true"
        />
        <span class="font-mono text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          Awaiting next run
        </span>
      </div>

      <h2 class="mt-4 text-xl font-semibold tracking-tight">
        {{ days ? `No runs in the last ${days} days` : 'No recent runs' }}
      </h2>
      <p class="mt-1.5 text-sm text-muted-foreground">
        <template v-if="days">
          Your plan keeps {{ days }} days of history, so the older runs of {{ names }} were deleted.
        </template>
        Push a new run and it shows up here.
      </p>

      <div v-if="summary?.tier === 'free'" class="mt-6">
        <Button as-child variant="outline" size="sm" class="font-mono text-xs">
          <RouterLink :to="{ name: 'settings-workspace' }">
            Keep a longer history
          </RouterLink>
        </Button>
      </div>
    </div>
  </div>
</template>
