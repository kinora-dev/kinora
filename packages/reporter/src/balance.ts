import type { FullConfig, Suite, TestCase } from '@playwright/test/reporter'
import { balanceUnits, medianDuration } from '@kinora/core'

// Playwright's `TestRun`, typed here since it only exists from 1.62 on (`mode` from 1.65).
export interface PreprocessTestRun {
  exclude: (test: TestCase | Suite) => void
  skipSharding: () => void
  mode?: (suite: Suite) => 'serial' | 'parallel' | 'default'
}

export interface PreprocessParams {
  config: FullConfig
  suite: Suite
  testRun: PreprocessTestRun
}

// Setup and teardown projects run in full on every shard that needs them: Playwright refuses to
// exclude their tests.
function dependencyProjects(suite: Suite): Set<string> {
  const projects = suite.suites.flatMap(s => s.project() ?? [])
  return new Set(projects.flatMap(p => [...p.dependencies, ...(p.teardown ? [p.teardown] : [])]))
}

// What has to stay on one shard, as Playwright groups it: a single test where tests run in
// parallel, else its serial (or default) describe, else its file.
function unitOf(test: TestCase, testRun: PreprocessTestRun): TestCase | Suite {
  const path: Suite[] = []
  let suite: Suite | undefined = test.parent
  for (; suite && suite.type !== 'project'; suite = suite.parent)
    path.unshift(suite)
  const file = path.find(s => s.type === 'file') ?? test.parent
  if (!testRun.mode)
    return file
  let parallel = !!suite && testRun.mode(suite) === 'parallel'
  for (const s of path) {
    const isParallel = testRun.mode(s) === 'parallel'
    if (parallel && !isParallel)
      return s
    parallel ||= isParallel
  }
  return parallel ? test : file
}

export interface BalancedShard {
  tests: number
  total: number
  // Estimated ms.
  duration: number
}

// Replaces Playwright's split by test count: keeps this shard's tests, excludes the others.
export function balanceShard({ config, suite, testRun }: PreprocessParams, durations: Record<string, number>, keyOf: (t: TestCase) => string): BalancedShard {
  const { current, total } = config.shard!
  const dependencies = dependencyProjects(suite)
  const tests = suite.suites.filter(s => !dependencies.has(s.project()?.name ?? '')).flatMap(s => s.allTests())
  const byKey = new Map(Object.entries(durations))
  const fallback = medianDuration(tests.flatMap(t => byKey.get(keyOf(t)) ?? []))

  const units = new Map<TestCase | Suite, { key: string, tests: TestCase[], duration: number }>()
  for (const t of tests) {
    const key = keyOf(t)
    const target = unitOf(t, testRun)
    const unit = units.get(target) ?? { key, tests: [], duration: 0 }
    unit.tests.push(t)
    unit.duration += t.expectedStatus === 'skipped' ? 0 : byKey.get(key) ?? fallback
    units.set(target, unit)
  }

  testRun.skipSharding()
  const shards = balanceUnits([...units.values()], total)
  for (const [i, shard] of shards.entries()) {
    if (i !== current - 1)
      shard.units.flatMap(u => u.tests).forEach(t => testRun.exclude(t))
  }
  const mine = shards[current - 1]
  return { tests: mine.units.reduce((n, u) => n + u.tests.length, 0), total: tests.length, duration: mine.duration }
}
