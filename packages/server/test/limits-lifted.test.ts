import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Plan caps and the per-tier purge only exist in cloud mode; the test env runs self-host.
vi.mock('../src/lib/env', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/lib/env')>()),
  cloud: { accessToken: 'test', webhookSecret: 'test', teamProductId: 'team', proProductId: 'pro' },
}))
vi.resetModules()

const { getEntitlements } = await import('../src/billing/entitlements')
const { purgeExpiredRuns } = await import('../src/billing/retention')
const { db } = await import('../src/db')
const { organization, project, run } = await import('../src/db/schemas/index')
const { resetDb } = await import('./helpers')

const DAY = 24 * 60 * 60 * 1000

beforeEach(resetDb)

// Inserted directly: signing up in cloud mode would call Polar.
async function seedOrg(limitsLiftedUntil: Date | null): Promise<string> {
  const id = randomUUID()
  await db.insert(organization).values({ id, name: 'org', slug: `org-${id}`, limitsLiftedUntil })
  return id
}

async function seedRun(orgId: string, startedAt: Date): Promise<string> {
  const projectId = randomUUID()
  await db.insert(project).values({ id: projectId, organizationId: orgId, slug: `p-${projectId}`, name: 'p' })
  const id = randomUUID()
  await db.insert(run).values({ id, projectId, startedAt, duration: 0, counts: { total: 0, expected: 0, unexpected: 0, flaky: 0, skipped: 0 } })
  return id
}

const exists = async (runId: string) => !!(await db.query.run.findFirst({ where: eq(run.id, runId), columns: { id: true } }))

describe('lifted limits', () => {
  it('lift every cap of a free workspace until the date, then restore them', async () => {
    const lifted = await seedOrg(new Date(Date.now() + 10 * DAY))
    const expired = await seedOrg(new Date(Date.now() - DAY))

    expect(await getEntitlements(lifted)).toMatchObject({ tier: 'free', includedResults: Infinity, maxProjects: Infinity, storageBytes: Infinity, retentionDays: Infinity })
    expect(await getEntitlements(expired)).toMatchObject({ tier: 'free', includedResults: 2500, maxProjects: 1, retentionDays: 7 })
  })

  it('keep a lifted workspace out of the free purge, and purge it again once the date passed', async () => {
    const now = new Date()
    const liftedRun = await seedRun(await seedOrg(new Date(now.getTime() + 10 * DAY)), new Date(now.getTime() - 30 * DAY))
    const expiredRun = await seedRun(await seedOrg(new Date(now.getTime() - DAY)), new Date(now.getTime() - 30 * DAY))
    const freeRun = await seedRun(await seedOrg(null), new Date(now.getTime() - 30 * DAY))

    await purgeExpiredRuns(now)

    expect(await exists(liftedRun)).toBe(true)
    expect(await exists(expiredRun)).toBe(false)
    expect(await exists(freeRun)).toBe(false)
  })
})
