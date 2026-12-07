import type { AttachmentKind, CiMeta, Counts, GitMeta, IngestRun, IngestRunResult, NormTest, PrCommentOption, PrReportOptions, PrStatusOption, RunInterruption } from '@kinora/core'
import type { FullConfig, FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter'
import type { Buffer } from 'node:buffer'
import { readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { a11yFromScans, artifactsToUpload, createIngestClient, DEFAULT_KINORA_URL, DEFAULT_UPLOAD_ATTACHMENTS, describeRetry, detectCiEnv, effectiveAttachments, flakyTestsOf, IngestError, makeTestKey, parseAxeScan, postToPr, prLegLabel, resolvePrContext, resolvePrReportOptions, resolveShardGroup, runWorkers, shardFromEnv, uploadArtifacts } from '@kinora/core'

export interface KinoraReporterOptions {
  /** kinora server base URL. Defaults to env KINORA_URL, then the hosted cloud. Set for self-host. */
  url?: string
  /** Project API token. Defaults to env KINORA_TOKEN (keep it out of the config file). */
  token?: string
  /** Target project. `name` defaults to `slug`. */
  project: { slug: string, name?: string }
  git?: GitMeta
  ci?: CiMeta
  /**
   * Post/update a summary comment on the GitHub PR (uses the job's GITHUB_TOKEN; needs
   * `permissions: pull-requests: write`), the GitLab MR (needs a GITLAB_TOKEN CI variable with
   * the `api` scope) or the Bitbucket Cloud PR (needs a BITBUCKET_TOKEN pipeline variable with
   * pull requests: write). `label` distinguishes matrix legs sharing one PR.
   */
  prComment?: PrCommentOption
  /**
   * Set a `kinora / <project>` commit status on the GitHub PR (needs `permissions: statuses: write`)
   * or the GitLab MR pipeline (GITLAB_TOKEN with the Developer role): red only for tests newly
   * failing vs the base branch, so branch protection or "Pipelines must succeed" can require it.
   * Not on Bitbucket yet. `label` distinguishes matrix legs, defaulting to the `prComment` one.
   */
  prStatus?: PrStatusOption
  /**
   * Which attachment kinds to upload. Defaults to `['trace', 'snapshot']` (`snapshot` = the images
   * of a failed screenshot assertion, shown as a comparison). Add `'video'` / `'screenshot'`
   * to host them on their own, which is what you want when `trace` is off (with tracing on,
   * Playwright already embeds them in the trace.zip).
   */
  uploadAttachments?: AttachmentKind[]
  /**
   * Sharded runs (`--shard`): the uploads of every shard of one CI run are assembled into a single
   * kinora run. Shards are grouped by this key, defaulting to env KINORA_GROUP_KEY, then the CI run
   * (GITHUB_RUN_ID / CI_PIPELINE_ID / BITBUCKET_PIPELINE_UUID). `false` uploads each shard as its own run.
   */
  groupKey?: string | false
}

// Rebuild the json-report identity (file path + title path + project) from the
// reporter suite tree so testKey matches the CLI path. Suite titles: file path
// for `file` suites, describe title for `describe`, project name for `project`.
function identity(test: TestCase): { file: string, titlePath: string[], projectName: string } {
  let file = ''
  let projectName = ''
  const describes: string[] = []
  let suite: Suite | undefined = test.parent
  while (suite) {
    if (suite.type === 'file')
      file = suite.title
    else if (suite.type === 'project')
      projectName = suite.title
    else if (suite.type === 'describe' && suite.title)
      describes.unshift(suite.title)
    suite = suite.parent
  }
  return { file, titlePath: [file, ...describes, test.title], projectName }
}

// A JSON attachment past this size is not an axe scan worth parsing in the reporter.
const MAX_SCAN_BYTES = 20 * 1024 * 1024

// The axe scans a test attached as JSON (`testInfo.attach(name, { body: JSON.stringify(results),
// contentType: 'application/json' })`, or the same from a file).
function axeScans(attachments: { contentType: string, body?: Buffer, path?: string }[]): { violations: unknown[] }[] {
  return attachments.flatMap((a) => {
    if (!a.contentType.includes('json'))
      return []
    try {
      const text = a.body
        ? (a.body.length <= MAX_SCAN_BYTES ? a.body.toString('utf8') : undefined)
        : a.path && statSync(a.path).size <= MAX_SCAN_BYTES ? readFileSync(a.path, 'utf8') : undefined
      const scan = text ? parseAxeScan(text) : undefined
      return scan ? [scan] : []
    }
    catch {
      return [] // unreadable file: not worth failing the upload
    }
  })
}

function toNormTest(test: TestCase): NormTest {
  const { file, titlePath, projectName } = identity(test)
  const last = test.results.at(-1)
  const attachments = effectiveAttachments(test.results)
  const a11y = a11yFromScans(axeScans(attachments), test.ok())
  return {
    testKey: makeTestKey(file, titlePath, projectName),
    title: test.title,
    titlePath,
    file,
    line: test.location.line,
    column: test.location.column,
    projectName,
    status: test.outcome(),
    ok: test.ok(),
    duration: test.results.reduce((sum, r) => sum + r.duration, 0),
    retries: Math.max(0, test.results.length - 1),
    tags: test.tags,
    annotations: test.annotations.map(a => ({ type: a.type, description: a.description })),
    errors: (last?.errors ?? []).flatMap(e =>
      e.message ? [{ message: e.message, stack: e.stack, location: e.location }] : [],
    ),
    attachments: attachments.map(a => ({
      name: a.name,
      contentType: a.contentType,
      path: a.path,
      hasBody: a.body != null,
    })),
    ...a11y && { a11y },
  }
}

// A test the runner stopped before (no result) or during (an `interrupted` result) has the outcome
// `skipped`: on a cut-short run, only the tests that ran are uploaded, or each of the others would
// record a skipped run in its history.
function didRun(test: Pick<TestCase, 'results' | 'expectedStatus'>): boolean {
  return test.results.some(r => r.status !== 'interrupted' && (r.status !== 'skipped' || test.expectedStatus === 'skipped'))
}

// maxFailures ends the run as plain `failed`: replay the runner's own count (a test failing after
// its last retry) to tell it from a run that went to its end.
function interruptionOf(status: FullResult['status'], tests: TestCase[], maxFailures: number): RunInterruption | undefined {
  if (status === 'interrupted' || status === 'timedout')
    return status
  const failed = tests.filter(t => t.outcome() === 'unexpected' && t.results.length > t.retries).length
  return maxFailures > 0 && failed >= maxFailures && tests.some(t => !didRun(t)) ? 'bailed' : undefined
}

const INTERRUPTION_LOG: Record<RunInterruption, string> = { interrupted: 'interrupted', timedout: 'timed out', bailed: 'stopped at maxFailures' }

// A cancelled CI job gets SIGTERM a few seconds after SIGINT (~7.5s on GitHub Actions): retry
// briefly so the run lands before that, rather than wait out a server restart.
const INTERRUPTED_RETRY_DELAYS = [500, 1000]

function countsOf(tests: NormTest[]): Counts {
  const counts: Counts = { total: tests.length, expected: 0, unexpected: 0, flaky: 0, skipped: 0 }
  for (const t of tests)
    counts[t.status]++
  return counts
}

export default class KinoraReporter implements Reporter {
  private suite: Suite | undefined
  private config: FullConfig | undefined

  constructor(private readonly options: KinoraReporterOptions) {}

  onBegin(config: FullConfig, suite: Suite): void {
    this.config = config
    this.suite = suite
  }

  async onEnd(result: FullResult): Promise<void> {
    const url = this.options.url ?? process.env.KINORA_URL ?? DEFAULT_KINORA_URL
    const token = this.options.token ?? process.env.KINORA_TOKEN
    if (!token) {
      console.warn('[kinora] skipping upload: missing token (set KINORA_TOKEN)')
      return
    }

    const all = this.suite?.allTests() ?? []
    const interruption = interruptionOf(result.status, all, this.config?.maxFailures ?? 0)
    const tests = (interruption ? all.filter(didRun) : all).map(toNormTest)
    const detected = detectCiEnv(process.env)
    const shard = this.shard()
    const group = shard && this.options.groupKey !== false
      ? resolveShardGroup(process.env, { groupKey: this.options.groupKey, leg: prLegLabel(this.prOptions()) })
      : undefined
    const baseUrls = [...new Set((this.config?.projects ?? []).flatMap(p => p.use.baseURL ? [p.use.baseURL] : []))]
    const payload: IngestRun = {
      project: { slug: this.options.project.slug, name: this.options.project.name ?? this.options.project.slug },
      run: {
        startedAt: result.startTime.toISOString(),
        duration: result.duration,
        counts: countsOf(tests),
        playwrightVersion: this.config?.version,
        workers: runWorkers(this.config),
        git: this.options.git ?? detected.git,
        ci: this.options.ci ?? detected.ci,
        ...(baseUrls.length && { baseUrls }),
        ...(interruption && { interruption }),
        ...(shard && group && { ...group, shard: { current: shard.current, total: shard.total } }),
      },
      tests,
    }

    try {
      const cancelled = interruption === 'interrupted'
      const client = createIngestClient({
        baseUrl: url,
        token,
        regression: !cancelled && !!(this.options.prComment || this.options.prStatus),
        ...(cancelled && { retryDelays: INTERRUPTED_RETRY_DELAYS }),
        onRetry: info => console.warn(`[kinora] ${describeRetry(info)}`),
      })
      const res = await client.uploadRun(payload)

      const artifacts = await uploadArtifacts(client, res.runId, artifactsToUpload(tests, this.options.uploadAttachments ?? DEFAULT_UPLOAD_ATTACHMENTS), {
        read: readFile,
        onFailed: (a, err) => console.warn(`[kinora] ${a.name} upload failed for ${a.testKey}:`, err instanceof Error ? err.message : err),
      })
      // eslint-disable-next-line no-console -- a reporter's job is to report
      console.log(`[kinora] uploaded ${res.tests} tests + ${artifacts} artifacts (run ${res.runId}${res.shardProgress ? `, ${res.shardProgress.landed} of ${res.shardProgress.total} shards` : ''})`)
      if (res.incident)
        console.warn(`[kinora] environment incident, not counted: ${res.incident.reason}`)
      if (interruption)
        console.warn(`[kinora] run ${INTERRUPTION_LOG[interruption]}: uploaded the tests that ran (${tests.length} of ${all.length})`)

      // A cancelled run is often superseded by a newer push: its PR report would overwrite that one's.
      if (!cancelled)
        await this.maybePostToPr(payload, res)
    }
    catch (err) {
      if (err instanceof IngestError && err.status === 402)
        console.warn(`[kinora] ${err.message}`)
      else
        console.error(`[kinora] upload failed:`, err instanceof Error ? err.message : err)
    }
  }

  private shard() {
    return this.config?.shard ?? shardFromEnv(process.env)
  }

  private prOptions(): PrReportOptions {
    return resolvePrReportOptions(this.options.prComment, this.options.prStatus)
  }

  // Best-effort PR/MR comment and commit status from the CI job. Never throws (mirrors "upload never fails the run").
  private async maybePostToPr(payload: IngestRun, res: IngestRunResult): Promise<void> {
    const opts = this.prOptions()
    if (!opts.comment && !opts.status)
      return
    const grouped = !!payload.run.groupKey
    // Every shard of a grouped run updates the PR with the shards landed so far. A server that
    // predates grouping sends no progress: each shard is then a partial run of its own.
    if (grouped && !res.shardProgress)
      return
    // An ungrouped shard is a partial run: only the merged report (blob + merge-reports) posts.
    const env = this.shard() && !grouped ? { ...process.env, __KINORA_IS_SHARD: '1' } : process.env
    const ctx = resolvePrContext(env, (p) => {
      try {
        return readFileSync(p, 'utf8')
      }
      catch {
        return undefined
      }
    })
    if (!ctx)
      return
    await postToPr(ctx, opts, {
      projectSlug: payload.project.slug,
      projectName: payload.project.name,
      runUrl: res.runUrl,
      ciRunUrl: payload.run.ci?.runUrl,
      counts: res.counts ?? payload.run.counts,
      regression: res.regression,
      flaky: res.flaky ?? flakyTestsOf(payload.tests),
      baseBranch: payload.run.git?.baseBranch,
      ...(res.shardProgress && { shards: { runId: res.runId, ...res.shardProgress } }),
      ...(res.incident && { incident: res.incident }),
      ...(payload.run.interruption && { interruption: payload.run.interruption }),
    }, { info: m => console.warn(`[kinora] ${m}`), warn: m => console.warn(`[kinora] ${m}`) })
  }
}
