import type { Context } from 'hono'
import { randomUUID } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { zValidator } from '@hono/zod-validator'
import { countsByTagFrom, countsFromTests, detectIncident, flakyTestsOf, ingestRunSchema, shardPlanRequestSchema } from '@kinora/core'
import busboy from 'busboy'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { notifyRun } from '../alerts/notify'
import { getEntitlements, ingestCapError, quotaCrossing, quotaWarningText, storageCapError, usageEmailEnabled } from '../billing/entitlements'
import { meterRun, meterShard } from '../billing/metering'
import { polarClient } from '../billing/polar'
import { currentPeriodResults, isHistory, projectSlugs, recordResults, storageBytes } from '../billing/usage'
import { db } from '../db'
import { artifact, member, organization, project, run, test, user } from '../db/schemas/index'
import { auth } from '../lib/auth'
import { env } from '../lib/env'
import { logger } from '../lib/logger'
import { sendMail } from '../lib/mailer'
import { isTransientStorageError, storage } from '../lib/storage'
import { pinnedKeys, pinUploadedTrace } from '../reports/quarantine'
import { computeRegression, testsOfRun } from '../reports/regression'
import { shardDurations } from '../reports/shard-plan'
import { registerReadRoutes } from './read'
import { insertTests, isGrouped, landShard, refillsLandedSlot } from './shards'

const BEARER_PREFIX = 'Bearer '
const INGEST_MAX_JSON_MB = 25
const IDEMPOTENCY_KEY_MAX_LENGTH = 255
const idempotencyKeyError = { error: `Idempotency-Key longer than ${IDEMPOTENCY_KEY_MAX_LENGTH} characters` }
// Matches the /api/v1 bodyLimit; busboy truncates the file part past this so RAM/disk stay bounded.
const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024

// Public ingest API (api-key authed) - the reporter / cli upload here. The token's
// referenceId is the owning organization id.
export const publicApi = new Hono<{ Variables: { orgId: string } }>()

// Better Auth's `start`: lets a rejected key be matched to its row without logging the secret.
const KEY_START_LENGTH = 6

// Clients print `error` as-is in the CI log, so it says what to do next.
export function apiKeyRejection(reason: string, key: string | null): string {
  const tokensUrl = `${env.WEB_ORIGIN}/settings/workspace`
  if (key === null)
    return 'Missing API key: send "Authorization: Bearer <token>" (the reporter and CLI read it from KINORA_TOKEN).'
  if (reason === 'KEY_DISABLED' || reason === 'KEY_EXPIRED')
    return `This API key is ${reason === 'KEY_DISABLED' ? 'disabled' : 'expired'}. Create a new one at ${tokensUrl}`
  const prefixHint = key.length <= KEY_START_LENGTH + 2 ? ' This looks like the short prefix from the token list, not the full token.' : ''
  return `Invalid API key for ${env.BASE_URL}.${prefixHint} Use the full token, shown once when it was created, or create a new one at ${tokensUrl}`
}

publicApi.use('*', async (c, next) => {
  const header = c.req.header('Authorization')
  const key = header?.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length).trim() : null
  const verification = key ? await auth.api.verifyApiKey({ body: { key } }) : null
  if (!key || !verification?.valid || !verification.key) {
    const reason = key ? (verification?.error?.code ?? 'INVALID_API_KEY') : 'MISSING'
    logger.warn({ reason, keyStart: key?.slice(0, KEY_START_LENGTH), keyLength: key?.length }, 'api key rejected')
    return c.json({ error: apiKeyRejection(reason, key) }, 401)
  }

  c.set('orgId', verification.key.referenceId)
  await next()
})

// GET read routes (MCP server / API-key clients): registered after auth so they inherit the Bearer check.
registerReadRoutes(publicApi)

// A run report is JSON; cap it well below the trace.zip artifact limit so a huge body can't OOM the parse.
const ingestJsonLimit = bodyLimit({
  maxSize: INGEST_MAX_JSON_MB * 1024 * 1024,
  onError: c => c.json({ error: 'Payload too large' }, 413),
})

publicApi.post('/runs', ingestJsonLimit, zValidator('json', ingestRunSchema), async (c) => {
  const orgId = c.get('orgId')
  const input = c.req.valid('json')
  // Backfill only suppresses alerts (anti-spam); what is billed is decided by `history` below.
  const backfill = c.req.query('backfill') === '1'
  // Grouped shard uploads are already idempotent: a re-sent shard refills its slot.
  const idempotencyKey = isGrouped(input.run) ? undefined : idempotencyKeyOf(c)
  if (idempotencyKey === null)
    return c.json(idempotencyKeyError, 400)

  const entitlements = await getEntitlements(orgId)
  const existing = await db.query.project.findFirst({
    where: and(eq(project.organizationId, orgId), eq(project.slug, input.project.slug)),
    columns: { id: true },
  })
  const isNewProject = !existing
  // Checked before the plan caps: the replayed run was already counted when it first landed.
  const replayed = existing && idempotencyKey ? await findIdempotentRun(existing.id, idempotencyKey) : undefined

  // Result cap is read only for free (the only metered tier); project count only when capped + new.
  const usedResults = entitlements.tier === 'free' ? await currentPeriodResults(orgId) : 0
  const projects = isNewProject && Number.isFinite(entitlements.maxProjects) ? await projectSlugs(orgId) : []
  const refill = !!existing && isGrouped(input.run) && await refillsLandedSlot(existing.id, input.run)
  const cap = refill || replayed ? null : ingestCapError(entitlements, usedResults, isNewProject, projects)
  if (cap)
    return c.json(cap, 402)

  const startedAt = new Date(input.run.startedAt)
  const org = await db.query.organization.findFirst({
    where: eq(organization.id, orgId),
    columns: { createdAt: true, usageNearEmailEnabled: true, usageLimitEmailEnabled: true },
  })
  const history = !!org && isHistory(startedAt, org.createdAt)
  const billable = Boolean(polarClient) && input.tests.length > 0 && !history

  const result = await db.transaction(async (tx) => {
    let projectId = existing?.id
    if (!projectId) {
      // Concurrent imports race to create the same slug; let the unique index arbitrate, then re-read.
      const inserted = await tx.insert(project).values({
        id: randomUUID(),
        organizationId: orgId,
        slug: input.project.slug,
        name: input.project.name,
      }).onConflictDoNothing({ target: [project.organizationId, project.slug] }).returning({ id: project.id })
      projectId = inserted[0]?.id ?? (await tx.query.project.findFirst({
        where: and(eq(project.organizationId, orgId), eq(project.slug, input.project.slug)),
        columns: { id: true },
      }))?.id
    }
    if (!projectId)
      throw new Error('project upsert returned no id')

    if (replayed)
      return { projectId, runId: replayed.id, tests: input.tests.length, results: 0, startedAt: replayed.startedAt, incident: replayed.incident, shard: undefined, replayed: true }

    const { run: runInput } = input
    if (isGrouped(runInput)) {
      const shard = await landShard(tx, projectId, { ...input, run: runInput }, billable)
      await recordResults(tx, orgId, history ? startedAt : new Date(), shard.results)
      return { projectId, runId: shard.runId, tests: input.tests.length, results: shard.results, startedAt: shard.startedAt, incident: shard.incident, shard, replayed: false }
    }

    const runId = randomUUID()
    const incident = detectIncident(input.tests, input.run.baseUrls)
    const inserted = await tx.insert(run).values({
      id: runId,
      projectId,
      startedAt,
      // Playwright reports fractional ms; the column is integer.
      duration: Math.round(input.run.duration),
      counts: input.run.counts,
      countsByTag: countsByTagFrom(input.tests),
      playwrightVersion: input.run.playwrightVersion,
      workers: input.run.workers,
      git: input.run.git,
      ci: input.run.ci,
      shards: input.run.shards,
      meterPending: billable,
      idempotencyKey,
      baseUrls: input.run.baseUrls,
      interruption: input.run.interruption,
      incident,
    }).onConflictDoNothing().returning({ id: run.id })
    if (inserted.length === 0) {
      // A concurrent attempt with the same key committed first.
      const prior = await findIdempotentRun(projectId, idempotencyKey!, tx)
      if (!prior)
        throw new Error('idempotent run conflict without a stored run')
      return { projectId, runId: prior.id, tests: input.tests.length, results: 0, startedAt: prior.startedAt, incident: prior.incident, shard: undefined, replayed: true }
    }
    await insertTests(tx, runId, projectId, input.tests)
    await recordResults(tx, orgId, history ? startedAt : new Date(), input.tests.length)

    return { projectId, runId, tests: input.tests.length, results: input.tests.length, startedAt, incident, shard: undefined, replayed: false }
  })
  const { shard } = result
  const incident = result.incident ?? undefined

  if (shard) {
    if (billable && shard.results > 0)
      await meterShard(result.runId, orgId, shard.slot, shard.results)
    const pinned = await pinnedKeys(shard.orphanedKeys)
    for (const key of shard.orphanedKeys.filter(k => !pinned.has(k)))
      await storage.delete(key).catch(error => logger.error({ error, key }, 'replaced shard artifact cleanup failed'))
  }
  else if (billable && !result.replayed) {
    await meterRun(result.runId, orgId, result.tests)
  }

  // A grouped run is notified once, by the upload that completes it, with the tests of every shard.
  const complete = !shard || shard.status === 'complete'
  const runTests = shard ? await testsOfRun(result.runId) : input.tests
  if (!backfill && !result.replayed && (shard ? shard.notify : true)) {
    // Fire-and-forget: alerts hit external webhook/Slack/SMTP and must not block or fail the ingest response.
    void notifyRun({
      organizationId: orgId,
      projectId: result.projectId,
      runId: result.runId,
      startedAt: result.startedAt,
      branch: input.run.git?.branch,
      baseBranch: input.run.git?.baseBranch,
      counts: shard ? countsFromTests(runTests) : input.run.counts,
      tests: runTests,
      incident,
      interruption: shard ? shard.interruption : input.run.interruption,
    }).catch(error => logger.error({ error, runId: result.runId }, 'alert notify failed'))
  }

  // Free-tier usage warning, fired on the ingest that crosses 80% / 100% of the monthly cap.
  if (!backfill && !history && entitlements.tier === 'free' && result.results > 0) {
    const kind = quotaCrossing(usedResults, usedResults + result.results, entitlements.includedResults)
    if (kind && usageEmailEnabled(entitlements.tier, kind, org ?? {})) {
      try {
        const owner = await db.query.member.findFirst({
          where: and(eq(member.organizationId, orgId), eq(member.role, 'owner')),
          columns: { userId: true },
        })
        const u = owner
          ? await db.query.user.findFirst({ where: eq(user.id, owner.userId), columns: { email: true, name: true } })
          : null
        if (u) {
          sendMail({
            to: u.email,
            subject: kind === 'reached' ? 'You\'ve hit your kinora free limit' : 'You\'re nearing your kinora free limit',
            text: quotaWarningText(u.name, kind, usedResults + result.results, entitlements.includedResults, `${env.WEB_ORIGIN}/settings/workspace`),
          })
        }
      }
      catch (error) {
        logger.error({ error, orgId }, 'quota warning email failed')
      }
    }
  }

  // Durable dashboard URL (client only knows the api origin). Regression is only computed when the
  // client asks (?regression=1, set by prComment users) so the hot path isn't taxed for everyone,
  // and never fails the response for an already-committed run. A grouped run still waiting for
  // shards has nothing to compare yet, and an environment incident says nothing about the change.
  const runUrl = `${env.WEB_ORIGIN}/projects/${input.project.slug}/runs/${result.runId}`
  let regression
  if (!backfill && complete && !incident && c.req.query('regression') === '1') {
    try {
      regression = await computeRegression(result.projectId, runTests, {
        branch: input.run.git?.branch,
        baseBranch: input.run.git?.baseBranch,
        startedAt: result.startedAt,
      })
    }
    catch (error) {
      logger.error({ error, runId: result.runId }, 'regression compute failed')
    }
  }

  const grouped = shard && {
    status: shard.status,
    shardProgress: shard.shardProgress,
    counts: countsFromTests(runTests),
    flaky: flakyTestsOf(runTests),
  }
  return c.json({
    projectId: result.projectId,
    runId: result.runId,
    tests: result.tests,
    runUrl,
    ...(regression ? { regression } : {}),
    ...(incident && { incident }),
    ...grouped,
  }, result.replayed ? 200 : 201)
})

// A POST: the first shard to ask freezes the durations for the others.
publicApi.post('/projects/:slug/shard-plan', ingestJsonLimit, zValidator('json', shardPlanRequestSchema), async (c) => {
  return c.json({ durations: await shardDurations(c.get('orgId'), c.req.param('slug'), c.req.valid('json').groupKey) })
})

// undefined = no key sent; null = invalid.
function idempotencyKeyOf(c: Context): string | undefined | null {
  const key = c.req.header('Idempotency-Key')?.trim() || undefined
  return key && key.length > IDEMPOTENCY_KEY_MAX_LENGTH ? null : key
}

async function findIdempotentRun(projectId: string, key: string, tx: Pick<typeof db, 'query'> = db) {
  return tx.query.run.findFirst({
    where: and(eq(run.projectId, projectId), eq(run.idempotencyKey, key)),
    columns: { id: true, startedAt: true, incident: true },
  })
}

interface StreamedArtifact {
  key: string
  name: string
  contentType: string
  testKey: string
  size: number
}

const MIME_EXTENSIONS: Record<string, string> = {
  'application/zip': 'zip',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

// Playwright attachment names carry no extension ("trace", "video"), and /artifacts/* types its
// responses from the stored key, so the extension has to come from the content type.
function withExtension(name: string, contentType: string): string {
  const dot = name.lastIndexOf('.')
  const fromName = dot > 0 ? name.slice(dot + 1).replace(/\W/g, '') : ''
  const ext = MIME_EXTENSIONS[contentType.split(';')[0].trim()] || fromName || 'zip'
  return name.endsWith(`.${ext}`) ? name : `${name}.${ext}`
}

// Parse the multipart upload and stream the file part straight to storage so a large trace.zip is
// never fully buffered. null = no file part; { tooLarge } = file part exceeded the byte cap.
async function streamArtifact(c: Context, projectId: string, runId: string): Promise<StreamedArtifact | { tooLarge: true } | null> {
  const contentType = c.req.header('content-type') ?? ''
  const reqBody = c.req.raw.body
  if (!reqBody || !contentType.includes('multipart/form-data'))
    return null

  return new Promise((resolve, reject) => {
    const bb = busboy({ headers: { 'content-type': contentType }, limits: { files: 1, fields: 10, fileSize: MAX_ARTIFACT_BYTES } })
    let testKey = ''
    let nameField = ''
    let fileContentType = 'application/zip'
    let key = ''
    let size = 0
    let tooLarge = false
    let putPromise: Promise<void> | null = null
    let putError: unknown

    bb.on('field', (field, value) => {
      if (field === 'testKey')
        testKey = value
      else if (field === 'name')
        nameField = value
    })

    bb.on('file', (_field, fileStream, info) => {
      fileContentType = info.mimeType || 'application/zip'
      // The reporter sends the file part before the name field, so derive the key from its filename.
      const safeName = (info.filename || 'trace').replace(/[^\w.-]/g, '_').slice(0, 100) || 'trace'
      key = `${projectId}/${runId}/${randomUUID()}-${withExtension(safeName, fileContentType)}`
      fileStream.on('limit', () => {
        tooLarge = true
      })
      // Transform buffers + backpressures (unlike a raw 'data' listener), so counting loses no bytes.
      const counted = fileStream.pipe(new Transform({
        transform(chunk, _enc, cb) {
          size += chunk.length
          cb(null, chunk)
        },
      }))
      fileStream.on('error', err => counted.destroy(err))
      // Capture rather than reject here so a busboy 'error' before 'close' can't leave this unhandled.
      putPromise = storage.put(key, counted).catch((err) => {
        putError = err
      })
    })

    bb.on('error', reject)
    bb.on('close', () => {
      void (async () => {
        if (!putPromise)
          return resolve(null)
        await putPromise
        if (putError)
          return reject(putError)
        if (tooLarge) {
          await storage.delete(key).catch(() => {}) // drop the truncated object
          return resolve({ tooLarge: true })
        }
        resolve({ key, name: nameField || 'trace', contentType: fileContentType, testKey, size })
      })()
    })

    Readable.fromWeb(reqBody as Parameters<typeof Readable.fromWeb>[0]).pipe(bb)
  })
}

// Upload a trace.zip (or other binary artifact) for a run, linked to a test.
publicApi.post('/runs/:runId/artifacts', async (c) => {
  const orgId = c.get('orgId')
  const runId = c.req.param('runId')

  const r = await db.query.run.findFirst({
    where: eq(run.id, runId),
    columns: { id: true, projectId: true, startedAt: true, git: true, incident: true },
  })
  if (!r)
    return c.json({ error: 'Run not found' }, 404)

  const owner = await db.query.project.findFirst({
    where: and(eq(project.id, r.projectId), eq(project.organizationId, orgId)),
    columns: { id: true },
  })
  if (!owner)
    return c.json({ error: 'Run not found' }, 404)

  const idempotencyKey = idempotencyKeyOf(c)
  if (idempotencyKey === null)
    return c.json(idempotencyKeyError, 400)
  // A replay answers before the body is read, so a retried trace.zip is not streamed again.
  const prior = idempotencyKey ? await findIdempotentArtifact(runId, idempotencyKey) : undefined
  if (prior)
    return c.json({ url: await storage.url(prior.storageKey) }, 200)

  // One usage read per upload, reused after streaming to judge the artifact that just landed.
  const entitlements = await getEntitlements(orgId)
  const usedBytes = Number.isFinite(entitlements.storageBytes) ? await storageBytes(orgId) : 0
  // Probe with a single byte: no room for that means no room for anything, so skip reading the body.
  const full = storageCapError(entitlements, usedBytes, 1)
  if (full)
    return c.json(full, 402)

  let uploaded: Awaited<ReturnType<typeof streamArtifact>>
  try {
    uploaded = await streamArtifact(c, r.projectId, runId)
  }
  catch (err) {
    if (isTransientStorageError(err)) {
      logger.warn({ err, projectId: r.projectId, runId }, 'artifact storage temporarily unavailable')
      return c.json({ error: 'Artifact storage temporarily unavailable' }, 503)
    }
    throw err
  }
  if (!uploaded)
    return c.json({ error: 'file is required' }, 400)
  if ('tooLarge' in uploaded)
    return c.json({ error: 'Artifact too large' }, 413)

  const overCap = storageCapError(entitlements, usedBytes, uploaded.size)
  if (overCap) {
    await storage.delete(uploaded.key).catch(error => logger.error({ error, key: uploaded.key }, 'over-cap artifact cleanup failed'))
    return c.json(overCap, 402)
  }

  const t = uploaded.testKey
    ? await db.query.test.findFirst({
        where: and(eq(test.runId, runId), eq(test.testKey, uploaded.testKey)),
        columns: { id: true, testKey: true, status: true },
      })
    : undefined

  const inserted = await db.insert(artifact).values({
    id: randomUUID(),
    projectId: r.projectId,
    runId,
    testId: t?.id,
    name: uploaded.name,
    contentType: uploaded.contentType,
    storageKey: uploaded.key,
    size: uploaded.size,
    idempotencyKey,
  }).onConflictDoNothing().returning({ id: artifact.id })
  if (inserted.length === 0) {
    // A concurrent attempt with the same key committed first: keep its blob, drop ours.
    await storage.delete(uploaded.key).catch(error => logger.error({ error, key: uploaded.key }, 'duplicate artifact cleanup failed'))
    const winner = await findIdempotentArtifact(runId, idempotencyKey!)
    if (!winner)
      throw new Error('idempotent artifact conflict without a stored artifact')
    return c.json({ url: await storage.url(winner.storageKey) }, 200)
  }

  if (t) {
    await pinUploadedTrace(r, t, uploaded)
      .catch(error => logger.error({ error, runId, testKey: t.testKey }, 'quarantine trace pin failed'))
  }
  return c.json({ url: await storage.url(uploaded.key) }, 201)
})

async function findIdempotentArtifact(runId: string, key: string) {
  return db.query.artifact.findFirst({
    where: and(eq(artifact.runId, runId), eq(artifact.idempotencyKey, key)),
    columns: { storageKey: true },
  })
}
