import type { FullConfig, Suite, TestCase } from '@playwright/test/reporter'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { makeTestKey } from '@kinora/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { balanceShard } from '../src/balance'
import KinoraReporter from '../src/index'

const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli')
const CONFIG = fileURLToPath(new URL('./fixtures/balance/playwright.config.ts', import.meta.url))

const key = (project: string, file: string, ...titles: string[]) => makeTestKey(file, [file, ...titles], project)

// Every test of the fixture, twice for the repeatEach project.
const FILES = ['files/file-a.check.ts/one', 'files/file-a.check.ts/two', 'files/file-a.check.ts/three', 'files/file-b.check.ts/one', 'files/file-b.check.ts/skipped', 'files/file-b.check.ts/left', 'files/file-b.check.ts/right']
const PARALLEL = ['alone', 'slow', 'inside', 'first', 'second'].map(t => `parallel/parallel.check.ts/${t}`)
const ALL = [...FILES, ...PARALLEL, ...PARALLEL].sort()

interface Shard { code: number, output: string, uploads: string[][] }

async function runShards(shards: string[], plan: { durations?: Record<string, number>, status?: number }, env: Record<string, string> = {}): Promise<Shard[]> {
  return Promise.all(shards.map(async (shard) => {
    const uploads: string[][] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req.setEncoding('utf8'))
        body += chunk
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/v1/projects/web-app/shard-plan') {
        res.statusCode = JSON.parse(body).groupKey === 'ci-1' ? plan.status ?? 200 : 400
        res.end(JSON.stringify({ durations: plan.durations ?? {} }))
        return
      }
      if (req.url!.startsWith('/api/v1/runs'))
        uploads.push(JSON.parse(body).tests.map((t: { projectName: string, file: string, title: string }) => `${t.projectName}/${t.file}/${t.title}`))
      res.statusCode = 201
      res.end(JSON.stringify({ projectId: 'p', runId: 'r', tests: 0 }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const outputDir = await mkdtemp(join(tmpdir(), 'kinora-balance-'))
    try {
      const res = await promisify(execFile)(process.execPath, [PLAYWRIGHT_CLI, 'test', '-c', CONFIG, `--shard=${shard}`], {
        env: { ...process.env, BALANCE_OUTPUT_DIR: outputDir, KINORA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KINORA_TOKEN: 't', KINORA_GROUP_KEY: 'ci-1', KINORA_BALANCE_SHARDS: '', ...env },
      }).then(r => ({ ...r, code: 0 }), (error: { stdout: string, stderr: string, code: number }) => error)
      return { code: res.code, output: `${res.stdout}${res.stderr}`, uploads }
    }
    finally {
      await rm(outputDir, { recursive: true, force: true })
      await new Promise(resolve => server.close(resolve))
    }
  }))
}

const testsOf = (s: Shard) => s.uploads.flat().filter(t => !t.startsWith('setup/'))

describe('balanced shards in real Playwright runs', () => {
  it('runs every test on exactly one shard, by duration, keeping files and serial groups whole', async () => {
    const slow = key('parallel', 'parallel.check.ts', 'slow')
    const shards = await runShards(['1/3', '2/3', '3/3'], { durations: {
      [slow]: 60_000,
      [key('files', 'file-a.check.ts', 'one')]: 1000,
      [key('parallel', 'parallel.check.ts', 'alone')]: 1000,
    } })
    expect(shards.map(s => s.code), shards.map(s => s.output).join('\n')).toEqual([0, 0, 0])
    expect(shards.flatMap(testsOf).sort()).toEqual(ALL)

    // The two repeats of the slow test fill a shard each; everything else fits on the third.
    expect(shards.map(s => testsOf(s).length).sort((a, b) => a - b)).toEqual([1, 1, ALL.length - 2])
    expect(shards.filter(s => testsOf(s).join() === 'parallel/parallel.check.ts/slow')).toHaveLength(2)
    expect(shards.some(s => s.output.includes(`${ALL.length - 2} of ${ALL.length} tests`))).toBe(true)
    // The setup project runs where a test depends on it, and nowhere else.
    expect(shards.map(s => s.uploads.flat().includes('setup/setup.check.ts/signs in')).sort()).toEqual([false, false, true])
  }, 60_000)

  it('splits a project without history too, never cutting a file or a serial group', async () => {
    const shards = await runShards(['1/4', '2/4', '3/4', '4/4'], {})
    expect(shards.flatMap(testsOf).sort()).toEqual(ALL)
    for (const s of shards) {
      const tests = testsOf(s)
      const count = (t: string) => tests.filter(x => x.endsWith(`/${t}`)).length
      expect(count('first')).toBe(count('second'))
      expect([0, 3]).toContain(tests.filter(t => t.includes('file-a')).length)
      expect(tests.length).toBeLessThan(ALL.length / 2)
    }
  }, 60_000)

  it('stops the shard, uploading nothing, when the durations cannot be read', async () => {
    const [shard] = await runShards(['1/2'], { status: 500 })
    expect(shard.code).toBe(1)
    expect(shard.output).toContain('[kinora] could not balance the shards')
    expect(shard.uploads).toEqual([])
  }, 60_000)

  it('leaves the split to Playwright with KINORA_BALANCE_SHARDS=false', async () => {
    const shards = await runShards(['1/2', '2/2'], { status: 500 }, { KINORA_BALANCE_SHARDS: 'false' })
    expect(shards.map(s => s.code)).toEqual([0, 0])
    expect(shards.flatMap(testsOf).sort()).toEqual(ALL)
  }, 60_000)
})

describe('balanceShard', () => {
  type Mode = 'serial' | 'parallel' | 'default'
  interface FakeSuite { type: string, title: string, mode?: Mode, parent?: FakeSuite, suites: FakeSuite[], tests: TestCase[], allTests: () => TestCase[], project: () => object | undefined }

  function fakeSuite(type: string, title: string, children: (FakeSuite | string)[], opts: { mode?: Mode, project?: object } = {}): FakeSuite {
    const suite: FakeSuite = {
      type,
      title,
      mode: opts.mode,
      suites: children.filter(c => typeof c !== 'string'),
      tests: [],
      allTests: () => [...suite.tests, ...suite.suites.flatMap(s => s.allTests())],
      project: () => opts.project,
    }
    suite.suites.forEach(s => s.parent = suite)
    suite.tests = children.filter(c => typeof c === 'string').map(t => ({ title: t, parent: suite, expectedStatus: t.startsWith('skip') ? 'skipped' : 'passed' }) as unknown as TestCase)
    return suite
  }

  const root = () => fakeSuite('root', '', [
    fakeSuite('project', 'setup', [fakeSuite('file', 'setup.ts', ['signs in'])], { project: { name: 'setup', dependencies: [] } }),
    fakeSuite('project', 'web', [
      fakeSuite('file', 'a.ts', ['a1', 'a2', 'skip a3', fakeSuite('describe', 'ordered', ['s1', 's2'], { mode: 'serial' })]),
      fakeSuite('file', 'b.ts', ['b1']),
    ], { mode: 'parallel', project: { name: 'web', dependencies: ['setup'] } }),
  ])

  const modeOf = (suite: Suite): Mode => {
    for (let s: FakeSuite | undefined = suite as unknown as FakeSuite; s; s = s.parent) {
      if (s.mode)
        return s.mode
    }
    return 'default'
  }

  function keptBy(current: number, durations: Record<string, number>, mode?: typeof modeOf) {
    const suite = root()
    const excluded = new Set<unknown>()
    const testRun = { exclude: (t: unknown) => void excluded.add(t), skipSharding: vi.fn(), ...(mode && { mode }) }
    const shard = balanceShard({ config: { shard: { current, total: 2 } } as FullConfig, suite: suite as unknown as Suite, testRun }, durations, t => t.title)
    expect(testRun.skipSharding).toHaveBeenCalledOnce()
    return { ...shard, kept: suite.allTests().filter(t => !excluded.has(t)).map(t => t.title) }
  }

  it('balances single tests and serial groups, and never touches a dependency project', () => {
    const durations = { a1: 50, a2: 10, s1: 20, s2: 20, b1: 10 }
    expect(keptBy(1, durations, modeOf)).toMatchObject({ kept: expect.arrayContaining(['signs in', 'a1']), total: 6 })
    expect(keptBy(2, durations, modeOf)).toMatchObject({ kept: expect.arrayContaining(['signs in', 's1', 's2']), total: 6 })
    // A skipped test weighs nothing.
    expect(keptBy(1, durations, modeOf).duration + keptBy(2, durations, modeOf).duration).toBe(110)
  })

  it('keeps files whole on a Playwright that does not tell the suite modes', () => {
    expect(keptBy(1, {}).kept).toEqual(['signs in', 'a1', 'a2', 'skip a3', 's1', 's2'])
    expect(keptBy(2, {})).toEqual({ kept: ['signs in', 'b1'], tests: 1, total: 6, duration: 1000 })
  })
})

describe('balanceShards fallbacks', () => {
  const config = { version: '1.61.0', shard: { current: 1, total: 2 } } as FullConfig
  const suite = { allTests: () => [], suites: [] } as unknown as Suite
  const CI_VARS = ['KINORA_GROUP_KEY', 'KINORA_TOKEN', 'GITHUB_RUN_ID', 'CI_PIPELINE_ID', 'BITBUCKET_PIPELINE_UUID']

  beforeEach(() => {
    for (const v of CI_VARS)
      vi.stubEnv(v, undefined)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  function setup(token?: string) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const testRun = { exclude: vi.fn(), skipSharding: vi.fn() }
    return { warn, testRun, reporter: new KinoraReporter({ url: 'https://api.example.com', token, project: { slug: 'web-app' }, balanceShards: true }) }
  }

  it('says so when Playwright is too old to call the hook', () => {
    const { warn, reporter } = setup('t')
    reporter.onBegin(config, suite)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('needs Playwright 1.62'))
  })

  it('keeps Playwright\'s split without a token or a CI run id, which every shard lacks alike', async () => {
    for (const [token, reason] of [[undefined, 'missing token'], ['t', 'no CI run id']] as const) {
      const { warn, testRun, reporter } = setup(token)
      await reporter.preprocess({ config, suite, testRun })
      expect(testRun.skipSharding).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason))
    }
  })

  it('leaves an unsharded run alone', async () => {
    const { warn, testRun, reporter } = setup('t')
    await reporter.preprocess({ config: { ...config, shard: null }, suite, testRun })
    reporter.onBegin({ ...config, shard: null }, suite)
    expect(testRun.skipSharding).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})
