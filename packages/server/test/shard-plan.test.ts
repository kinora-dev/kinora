import { makeTestKey } from '@kinora/core'
import { describe, expect, it } from 'vitest'
import { app } from '../src/app'
import { db } from '../src/db'
import { shardDurations } from '../src/reports/shard-plan'
import { createApiKey, createUser, ingest, ownedOrgId, runPayload } from './helpers'

const FILE = 'tests/checkout.spec.ts'
const KEY = makeTestKey(FILE, [FILE, 'completes a purchase'], 'chromium')
const HOUR = 60 * 60 * 1000

function payload(duration: number) {
  const p = runPayload()
  p.tests = p.tests.map(t => ({ ...t, testKey: KEY, duration }))
  return p
}

async function plan(key: string | null, groupKey: string, slug = 'web-app') {
  const res = await app.request(`/api/v1/projects/${slug}/shard-plan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) },
    body: JSON.stringify({ groupKey }),
  })
  return { status: res.status, durations: res.ok ? (await res.json() as { durations: Record<string, number> }).durations : undefined }
}

describe('shard plan', () => {
  it('keeps the durations of a CI run once its first shard asked, a first run included', async () => {
    const key = await createApiKey((await createUser()).id)
    // The project does not exist yet: its first shard may land before the last one asks.
    expect(await plan(key, 'gh-1')).toEqual({ status: 200, durations: {} })
    await ingest(key, payload(1000))
    expect((await plan(key, 'gh-1')).durations).toEqual({})
    expect((await plan(key, 'gh-2')).durations).toEqual({ [KEY]: 1000 })
  })

  it('gives shards asking at the same time the same durations', async () => {
    const key = await createApiKey((await createUser()).id)
    await ingest(key, payload(1000))
    const plans = await Promise.all(Array.from({ length: 8 }, () => plan(key, 'gh-1')))
    expect(plans.map(p => p.durations)).toEqual(plans.map(() => ({ [KEY]: 1000 })))
    expect(await db.query.shardPlan.findMany()).toHaveLength(1)
  })

  it('refreshes the durations after a few hours, without touching a CI run already planned', async () => {
    const user = await createUser()
    const key = await createApiKey(user.id)
    const org = await ownedOrgId(user.id)
    const start = new Date()
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR)
    await ingest(key, payload(1000))
    expect(await shardDurations(org, 'web-app', 'gh-1', start)).toEqual({ [KEY]: 1000 })
    await ingest(key, payload(3000))
    expect(await shardDurations(org, 'web-app', 'gh-2', at(1))).toEqual({ [KEY]: 1000 })
    expect(await shardDurations(org, 'web-app', 'gh-3', at(7))).toEqual({ [KEY]: 2000 })
    // A job re-run weeks later.
    expect(await shardDurations(org, 'web-app', 'gh-1', at(30 * 24))).toEqual({ [KEY]: 1000 })
    await shardDurations(org, 'web-app', 'gh-4', at(60 * 24))
    expect((await db.query.shardPlan.findMany()).map(p => p.groupKey)).toEqual(['gh-4'])
    expect(await db.query.shardSnapshot.findMany()).toHaveLength(1)
  })

  it('is scoped to the organization and needs a key', async () => {
    const [a, b] = await Promise.all(['a@test.dev', 'b@test.dev'].map(async email => createApiKey((await createUser(email)).id)))
    await ingest(a, payload(1000))
    expect((await plan(b, 'gh-1')).durations).toEqual({})
    expect((await plan(a, 'gh-1')).durations).toEqual({ [KEY]: 1000 })
    expect((await plan(null, 'gh-1')).status).toBe(401)
    expect((await plan(a, '')).status).toBe(400)
  })
})
