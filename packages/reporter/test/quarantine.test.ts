import type { FullConfig, FullResult, Suite, TestCase } from '@playwright/test/reporter'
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
import { afterEach, describe, expect, it, vi } from 'vitest'
import KinoraReporter from '../src/index'

const key = (title: string) => makeTestKey('a.spec.ts', ['a.spec.ts', title], 'chromium')

function fakeTest(title: string, outcome: 'expected' | 'unexpected' | 'flaky' = 'expected'): TestCase {
  return {
    parent: { type: 'file', title: 'a.spec.ts', parent: { type: 'project', title: 'chromium' } },
    title,
    location: { file: 'a.spec.ts', line: 1, column: 1 },
    results: [{ status: outcome === 'unexpected' ? 'failed' : 'passed', duration: 1, errors: [], attachments: [] }],
    expectedStatus: 'passed',
    retries: 0,
    outcome: () => outcome,
    ok: () => outcome !== 'unexpected',
    tags: [],
    annotations: [],
  } as unknown as TestCase
}

interface RunOptions { quarantined?: string[], quarantine?: boolean, status?: FullResult['status'], failOnFlakyTests?: boolean, quarantinesStatus?: number }

async function run(tests: TestCase[], opts: RunOptions = {}) {
  const fetchMock = vi.fn(async (url: unknown, _init?: RequestInit) => String(url).endsWith('/projects/web-app/quarantines')
    ? Response.json({ quarantines: (opts.quarantined ?? []).map(title => ({ testKey: key(title) })) }, { status: opts.quarantinesStatus ?? 200 })
    : Response.json({ projectId: 'p', runId: 'r', tests: tests.length }, { status: 201 }))
  vi.stubGlobal('fetch', fetchMock)
  const reporter = new KinoraReporter({ url: 'https://api.example.com', token: 't', project: { slug: 'web-app' }, quarantine: opts.quarantine ?? true })
  reporter.onBegin({ version: '1.66.0', failOnFlakyTests: opts.failOnFlakyTests ?? false } as FullConfig, { allTests: () => tests } as unknown as Suite)
  const result = await reporter.onEnd({ startTime: new Date(), duration: 1, status: opts.status ?? 'failed' } as FullResult)
  return { result, urls: fetchMock.mock.calls.map(c => String(c[0])) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('quarantine option', () => {
  it('passes a run whose only failures are quarantined, and still uploads it', async () => {
    const { result, urls } = await run([fakeTest('ok'), fakeTest('shaky', 'unexpected')], { quarantined: ['shaky'] })
    expect(result).toEqual({ status: 'passed' })
    expect(urls[0]).toBe('https://api.example.com/api/v1/runs')
  })

  it('leaves the run failed when another test failed', async () => {
    expect((await run([fakeTest('broken', 'unexpected'), fakeTest('shaky', 'unexpected')], { quarantined: ['shaky'] })).result).toBeUndefined()
  })

  it('leaves the run failed when the quarantines cannot be read', async () => {
    expect((await run([fakeTest('shaky', 'unexpected')], { quarantined: ['shaky'], quarantinesStatus: 500 })).result).toBeUndefined()
  })

  it('counts flaky tests as failures only under failOnFlakyTests', async () => {
    const tests = [fakeTest('shaky', 'unexpected'), fakeTest('flake', 'flaky')]
    expect((await run(tests, { quarantined: ['shaky'] })).result).toEqual({ status: 'passed' })
    expect((await run(tests, { quarantined: ['shaky'], failOnFlakyTests: true })).result).toBeUndefined()
    expect((await run(tests, { quarantined: ['shaky', 'flake'], failOnFlakyTests: true })).result).toEqual({ status: 'passed' })
  })

  it('reads no quarantine when off, or when the run passed or was cut short', async () => {
    for (const opts of [{ quarantine: false }, { status: 'passed' }, { status: 'timedout' }, { status: 'interrupted' }] as const) {
      const { result, urls } = await run([fakeTest('shaky', 'unexpected')], { quarantined: ['shaky'], ...opts })
      expect(result).toBeUndefined()
      expect(urls.filter(u => u.endsWith('/quarantines'))).toEqual([])
    }
  })
})

// The exit code is Playwright's to decide: check what it does with the reporter's answer.
describe('in a real Playwright run', () => {
  const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli')
  const CONFIG = fileURLToPath(new URL('./fixtures/quarantine/playwright.config.ts', import.meta.url))

  async function playwright(file: string, quarantined: string[], args: string[] = []) {
    const uploaded: { title: string, status: string }[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req.setEncoding('utf8'))
        body += chunk
      res.setHeader('content-type', 'application/json')
      if (req.url!.endsWith('/quarantines')) {
        res.end(JSON.stringify({ quarantines: quarantined.map(testKey => ({ testKey })) }))
        return
      }
      if (req.url!.endsWith('/runs'))
        uploaded.push(...JSON.parse(body).tests)
      res.statusCode = 201
      res.end(JSON.stringify({ projectId: 'p', runId: 'r', tests: uploaded.length }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const outputDir = await mkdtemp(join(tmpdir(), 'kinora-quarantine-'))
    try {
      const env = { ...process.env, QUARANTINE_FILES: file, QUARANTINE_OUTPUT_DIR: outputDir, KINORA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KINORA_TOKEN: 't' }
      const res = await promisify(execFile)(process.execPath, [PLAYWRIGHT_CLI, 'test', '-c', CONFIG, ...args], { env })
        .then(r => ({ ...r, code: 0 }), (error: { stdout: string, stderr: string, code: number }) => error)
      return { code: res.code, output: `${res.stdout}${res.stderr}`, uploaded: uploaded.map(t => `${t.title}: ${t.status}`) }
    }
    finally {
      await rm(outputDir, { recursive: true, force: true })
      await new Promise(resolve => server.close(resolve))
    }
  }

  const pays = makeTestKey('mixed.check.ts', ['mixed.check.ts', 'checkout', 'pays › with a card'], '')

  it.concurrent('exits 0 when only quarantined tests failed, skipped ones aside', async ({ expect }) => {
    const res = await playwright('mixed.check.ts', [pays])
    expect(res.output).toContain('[kinora] only quarantined tests failed, the run passes:\n  mixed.check.ts › checkout › pays › with a card')
    expect(res.code).toBe(0)
    expect(res.uploaded).toContain('pays › with a card: unexpected')
  }, 60_000)

  it.concurrent('exits 1 without the quarantine', async ({ expect }) => {
    expect((await playwright('mixed.check.ts', [])).code).toBe(1)
  }, 60_000)

  it.concurrent('exits 1 when the failure kept the rest of a serial group from running', async ({ expect }) => {
    const res = await playwright('serial.check.ts', [makeTestKey('serial.check.ts', ['serial.check.ts', 'signup', 'creates the account'], '')])
    expect(res.output).toContain('kept 1 other test from running')
    expect(res.code).toBe(1)
  }, 60_000)

  it.concurrent('exits 1 when the run also hit an error outside its tests', async ({ expect }) => {
    const res = await playwright('teardown.check.ts', [makeTestKey('teardown.check.ts', ['teardown.check.ts', 'fails'], '')])
    expect(res.output).toContain('error outside its tests')
    expect(res.code).toBe(1)
  }, 60_000)
})
