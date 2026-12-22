import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, lt } from 'drizzle-orm'
import { db } from '../db'
import { shardPlan, shardSnapshot } from '../db/schemas/index'
import { findProject, loadTestDurations } from './queries'

const HOUR_MS = 60 * 60 * 1000
// Medians over that many runs barely move in a few hours: CI runs share a snapshot meanwhile.
const DURATION_RUNS = 30
const SNAPSHOT_REUSE_MS = 6 * HOUR_MS
// GitHub re-runs a job up to 30 days later, and the re-run must read the durations of its first attempt.
const SNAPSHOT_KEEP_MS = 36 * 24 * HOUR_MS

async function planned(orgId: string, slug: string, groupKey: string): Promise<Record<string, number> | undefined> {
  const [row] = await db.select({ durations: shardSnapshot.durations })
    .from(shardPlan)
    .innerJoin(shardSnapshot, eq(shardPlan.snapshotId, shardSnapshot.id))
    .where(and(eq(shardPlan.organizationId, orgId), eq(shardPlan.projectSlug, slug), eq(shardPlan.groupKey, groupKey)))
  return row?.durations
}

async function currentSnapshot(orgId: string, slug: string, now: Date): Promise<string> {
  const ofProject = and(eq(shardSnapshot.organizationId, orgId), eq(shardSnapshot.projectSlug, slug))
  const [recent] = await db.select({ id: shardSnapshot.id, durations: shardSnapshot.durations })
    .from(shardSnapshot)
    .where(and(ofProject, gt(shardSnapshot.createdAt, new Date(now.getTime() - SNAPSHOT_REUSE_MS))))
    .orderBy(desc(shardSnapshot.createdAt))
    .limit(1)
  // An empty one is a project's first run: durations exist as soon as it lands.
  if (recent && Object.keys(recent.durations).length)
    return recent.id

  const p = await findProject(orgId, slug)
  const tests = p ? (await loadTestDurations(p, DURATION_RUNS)).tests : []
  const id = randomUUID()
  await db.insert(shardSnapshot).values({ id, organizationId: orgId, projectSlug: slug, durations: Object.fromEntries(tests.map(t => [t.testKey, t.duration])), createdAt: now })
  await db.delete(shardSnapshot).where(and(ofProject, lt(shardSnapshot.createdAt, new Date(now.getTime() - SNAPSHOT_KEEP_MS))))
  return id
}

// The durations every shard of a CI run balances with: frozen by the first one to ask, since shards
// reading different durations would skip or repeat tests. Keyed by slug, not project: the shards of
// a project's very first run ask before it exists.
export async function shardDurations(orgId: string, slug: string, groupKey: string, now = new Date()): Promise<Record<string, number>> {
  const existing = await planned(orgId, slug, groupKey)
  if (existing)
    return existing
  const snapshotId = await currentSnapshot(orgId, slug, now)
  // Shards asking at once race here: the first insert wins and all of them read it back.
  await db.insert(shardPlan).values({ organizationId: orgId, projectSlug: slug, groupKey, snapshotId }).onConflictDoNothing()
  const durations = await planned(orgId, slug, groupKey)
  if (!durations)
    throw new Error('shard plan vanished after insert')
  return durations
}
