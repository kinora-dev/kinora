import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { member, organization, subscription, user } from '../db/schemas/index'
import { cloud, env } from '../lib/env'
import { sendMail } from '../lib/mailer'

export type Tier = 'free' | 'team' | 'pro' | 'enterprise' | 'selfhost'

export interface Entitlements {
  tier: Tier
  maxProjects: number
  retentionDays: number
  includedResults: number
  storageBytes: number
  alerts: boolean
}

const GB = 1024 ** 3

const UNLIMITED: Omit<Entitlements, 'tier'> = {
  maxProjects: Number.POSITIVE_INFINITY,
  retentionDays: Number.POSITIVE_INFINITY,
  includedResults: Number.POSITIVE_INFINITY,
  storageBytes: Number.POSITIVE_INFINITY,
  alerts: true,
}

const LIMITS: Record<Tier, Omit<Entitlements, 'tier'>> = {
  free: { maxProjects: 1, retentionDays: 7, includedResults: 2_500, storageBytes: 2 * GB, alerts: false },
  team: { maxProjects: Number.POSITIVE_INFINITY, retentionDays: 90, includedResults: 10_000, storageBytes: 50 * GB, alerts: true },
  pro: { maxProjects: Number.POSITIVE_INFINITY, retentionDays: 365, includedResults: 50_000, storageBytes: 250 * GB, alerts: true },
  enterprise: UNLIMITED,
  selfhost: UNLIMITED,
}

// The plan's own limits, ignoring deployment mode and the admin bypass (see getEntitlements for those).
export function planLimits(tier: Tier): Omit<Entitlements, 'tier'> {
  return LIMITS[tier]
}

export function retentionDaysFor(tier: Tier): number {
  return LIMITS[tier].retentionDays
}

function tierForProduct(productId: string | undefined): 'free' | 'team' | 'pro' {
  if (!productId)
    return 'free'
  if (productId === env.POLAR_PRODUCT_TEAM_ID)
    return 'team'
  if (productId === env.POLAR_PRODUCT_PRO_ID)
    return 'pro'
  return 'free'
}

export function isActivePaid(tier: Tier, status: string | null | undefined): boolean {
  return tier !== 'free' && (status === 'active' || status === 'trialing')
}

export function becameActivePaid(prev: { tier: Tier, status: string | null } | null | undefined, nextTier: Tier, nextStatus: string | null): boolean {
  return !isActivePaid(prev?.tier ?? 'free', prev?.status) && isActivePaid(nextTier, nextStatus) && (nextTier === 'team' || nextTier === 'pro')
}

export function planActivatedText(name: string | null, tier: 'team' | 'pro', link: string): string {
  const l = LIMITS[tier]
  const label = tier === 'team' ? 'Team' : 'Pro'
  const support = tier === 'pro'
    ? 'Priority email support at hi@kinora.dev'
    : 'Email support at hi@kinora.dev'
  return `Hi${name ? ` ${name}` : ''},\n\nYour kinora ${label} plan is active. You now have:\n\n- ${l.includedResults.toLocaleString('en-US')} test results / month\n- ${l.retentionDays}-day history\n- Unlimited projects\n- Regression alerts (Slack, email, webhook)\n- ${support}\n\nOpen your dashboard: ${link}\n\nManage billing anytime under Settings -> Workspace.`
}

// Retention window shrank (downgrade): data past the new window becomes purge-eligible
export function retentionReduced(prevTier: Tier, nextTier: Tier): boolean {
  return retentionDaysFor(prevTier) > retentionDaysFor(nextTier)
}

export function retentionReducedText(name: string | null, tier: 'free' | 'team' | 'pro', link: string): string {
  const days = retentionDaysFor(tier)
  const label = tier === 'team' ? 'Team' : tier === 'pro' ? 'Pro' : 'Free'
  return `Hi${name ? ` ${name}` : ''},\n\nYour kinora workspace is now on the ${label} plan. Test history older than ${days} days will be removed at the next cleanup.\n\nUpgrade again to keep a longer history, or export what you need first: ${link}`
}

interface CustomerStateInput {
  userId: string | null | undefined
  polarCustomerId: string
  eventAt: Date
  subscriptions: Array<{
    productId: string
    status: string
    currentPeriodEnd: Date | null
    cancelAtPeriodEnd: boolean
  }>
}

export async function syncCustomerState(state: CustomerStateInput): Promise<void> {
  if (!state.userId)
    return

  // Polar customer = the org owner (externalId); the plan applies to the org they own.
  const owner = await db.query.member.findFirst({
    where: and(eq(member.userId, state.userId), eq(member.role, 'owner')),
    columns: { organizationId: true },
  })
  if (!owner)
    return

  const sub = state.subscriptions.find(s => tierForProduct(s.productId) !== 'free')
  const tier = tierForProduct(sub?.productId)

  const values = {
    polarCustomerId: state.polarCustomerId,
    tier,
    status: sub?.status ?? null,
    productId: sub?.productId ?? null,
    currentPeriodEnd: sub?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    stateChangedAt: state.eventAt,
  }

  const prev = await db.query.subscription.findFirst({
    where: eq(subscription.organizationId, owner.organizationId),
    columns: { tier: true, status: true, stateChangedAt: true },
  })

  // Polar doesn't guarantee webhook ordering; skip an event older than the applied state so a stale
  // empty-subscription payload can't overwrite an active paid plan. setWhere makes this race-safe.
  if (prev?.stateChangedAt && state.eventAt < prev.stateChangedAt)
    return

  await db
    .insert(subscription)
    .values({ organizationId: owner.organizationId, ...values })
    .onConflictDoUpdate({
      target: subscription.organizationId,
      set: values,
      setWhere: sql`${subscription.stateChangedAt} IS NULL OR ${subscription.stateChangedAt} <= excluded.state_changed_at`,
    })

  // Welcome and retention-drop are opposite transitions, so at most one fires; one user fetch covers both.
  const welcome = becameActivePaid(prev, tier, values.status) && (tier === 'team' || tier === 'pro')
  const reduced = retentionReduced(prev?.tier ?? 'free', tier)
  if (welcome || reduced) {
    const u = await db.query.user.findFirst({ where: eq(user.id, state.userId), columns: { email: true, name: true } })
    const link = env.WEB_ORIGIN
    if (u && welcome) {
      sendMail({
        to: u.email,
        subject: `Your kinora ${tier === 'team' ? 'Team' : 'Pro'} plan is active`,
        text: planActivatedText(u.name, tier, link),
      })
    }
    else if (u && reduced) {
      sendMail({
        to: u.email,
        subject: 'Your kinora history retention was reduced',
        text: retentionReducedText(u.name, tier, link),
      })
    }
  }
}

export interface SubscriptionState {
  status: string | null
  currentPeriodEnd: Date | null
  cancelAtPeriodEnd: boolean
}

export async function getSubscription(organizationId: string): Promise<SubscriptionState | null> {
  if (!cloud)
    return null

  const row = await db.query.subscription.findFirst({
    where: eq(subscription.organizationId, organizationId),
    columns: { status: true, currentPeriodEnd: true, cancelAtPeriodEnd: true },
  })
  return row ?? null
}

export async function ownerIsAdmin(organizationId: string): Promise<boolean> {
  const [owner] = await db
    .select({ role: user.role })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
    .limit(1)
  return owner?.role === 'admin'
}

export async function limitsLifted(organizationId: string, now = new Date()): Promise<boolean> {
  const org = await db.query.organization.findFirst({
    where: eq(organization.id, organizationId),
    columns: { limitsLiftedUntil: true },
  })
  return !!org?.limitsLiftedUntil && org.limitsLiftedUntil > now
}

export async function getEntitlements(organizationId: string): Promise<Entitlements> {
  if (!cloud)
    return { tier: 'selfhost', ...UNLIMITED }

  const row = await db.query.subscription.findFirst({
    where: eq(subscription.organizationId, organizationId),
    columns: { tier: true },
  })
  const tier = row?.tier ?? 'free'
  // Admins and workspaces under evaluation keep their real tier label but get no caps.
  if (await ownerIsAdmin(organizationId) || await limitsLifted(organizationId))
    return { tier, ...UNLIMITED }

  return { tier, ...LIMITS[tier] }
}

// The single ingest that crosses a usage threshold. Usage is monotonic within a month and resets
// monthly, so before/after the insert is enough to fire once per threshold - no persisted "warned" flag.
export function quotaCrossing(before: number, after: number, limit: number): 'reached' | 'near' | null {
  if (before < limit && after >= limit)
    return 'reached'
  const near = Math.floor(limit * 0.8)
  if (before < near && after >= near)
    return 'near'
  return null
}

export function quotaWarningText(name: string | null, kind: 'reached' | 'near', used: number, limit: number, link: string): string {
  const greeting = `Hi${name ? ` ${name}` : ''},`
  const l = limit.toLocaleString('en-US')
  if (kind === 'reached')
    return `${greeting}\n\nYour kinora workspace hit its monthly free limit of ${l} test results. New results are rejected until the monthly reset.\n\nUpgrade to keep ingesting: ${link}`
  return `${greeting}\n\nYour kinora workspace has used ${used.toLocaleString('en-US')} of its ${l} monthly free test results. Upgrade to avoid hitting the cap and dropping results: ${link}\n\nYou can turn off this 80% email in Settings -> Workspace: ${link}`
}

export interface UsageEmailSettings {
  usageNearEmailEnabled?: boolean | null
  usageLimitEmailEnabled?: boolean | null
}

export function usageEmailEnabled(tier: Tier, kind: 'reached' | 'near', settings: UsageEmailSettings): boolean {
  if (kind === 'near')
    return settings.usageNearEmailEnabled !== false
  if (tier === 'free')
    return true
  return settings.usageLimitEmailEnabled !== false
}

export interface IngestCap {
  error: string
  limit: number
}

// Plan caps enforced at ingest. Pure: caller supplies the current counts. Returns the 402
// payload to reject with, or null to allow.
export function ingestCapError(e: Entitlements, usedResults: number, isNewProject: boolean, existingSlugs: string[]): IngestCap | null {
  if (e.tier === 'free' && usedResults >= e.includedResults)
    return { error: 'Free plan monthly test-result limit reached. Upgrade to keep ingesting.', limit: e.includedResults }

  if (isNewProject && Number.isFinite(e.maxProjects) && existingSlugs.length >= e.maxProjects) {
    // Usually a changed or mistyped slug, not a real second project: name the one to reuse.
    const slugs = existingSlugs.map(s => `"${s}"`).join(', ')
    return {
      error: `Plan project limit reached (${e.maxProjects}): this workspace already has ${slugs}. Use that project slug in your reporter config, delete the project in its settings, or upgrade to add more projects.`,
      limit: e.maxProjects,
    }
  }

  return null
}

// Artifact storage cap. `incoming` is the artifact about to be stored (0 for a pre-flight check).
export function storageCapError(e: Entitlements, usedBytes: number, incoming = 0): IngestCap | null {
  if (!Number.isFinite(e.storageBytes) || usedBytes + incoming <= e.storageBytes)
    return null
  return {
    error: `Plan artifact storage limit reached (${formatBytes(e.storageBytes)}). Older runs free up space as they expire, or upgrade for more.`,
    limit: e.storageBytes,
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes))
    return 'unlimited'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${Math.round(value * 10) / 10} ${units[unit]}`
}
