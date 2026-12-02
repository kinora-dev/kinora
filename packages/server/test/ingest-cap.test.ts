import type { Entitlements } from '../src/billing/entitlements'
import { describe, expect, it } from 'vitest'
import { formatBytes, ingestCapError, quotaCrossing, quotaWarningText, storageCapError, usageEmailEnabled } from '../src/billing/entitlements'
import { overageCents, pickResultsMeter } from '../src/billing/polar'

const free: Entitlements = { tier: 'free', includedResults: 2500, maxProjects: 1, retentionDays: 7, storageBytes: 2 * 1024 ** 3, alerts: false }
const selfhost: Entitlements = { tier: 'selfhost', includedResults: Infinity, maxProjects: Infinity, retentionDays: Infinity, storageBytes: Infinity, alerts: true }

describe('ingestCapError', () => {
  it('blocks free tier once the monthly result limit is reached', () => {
    expect(ingestCapError(free, 2499, false, [])).toBeNull()
    expect(ingestCapError(free, 2500, false, [])).toEqual({ error: expect.stringContaining('monthly'), limit: 2500 })
  })

  it('blocks creating a new project beyond the limit, but not ingesting into an existing one', () => {
    const e = { ...free, includedResults: Infinity } // isolate the project cap
    expect(ingestCapError(e, 0, true, ['web-app'])).toEqual({ error: expect.stringContaining('already has "web-app". Use that project slug'), limit: 1 })
    expect(ingestCapError(e, 0, true, [])).toBeNull() // under the limit
    expect(ingestCapError(e, 0, false, ['a', 'b', 'c', 'd', 'e'])).toBeNull() // existing project: never blocked
  })

  it('never caps an unlimited tier', () => {
    expect(ingestCapError(selfhost, 1e9, true, ['a', 'b'])).toBeNull()
  })

  it('the result cap only applies to free, not paid tiers', () => {
    const team: Entitlements = { tier: 'team', includedResults: 10_000, maxProjects: Infinity, retentionDays: 90, storageBytes: 50 * 1024 ** 3, alerts: true }
    // Team is metered (overage billed), never hard-capped on results.
    expect(ingestCapError(team, 999_999, false, [])).toBeNull()
  })
})

describe('storageCapError', () => {
  const small: Entitlements = { ...free, storageBytes: 1000 }

  it('allows an artifact that still fits', () => {
    expect(storageCapError(small, 900, 100)).toBeNull()
  })

  it('blocks the artifact that would cross the limit', () => {
    expect(storageCapError(small, 900, 101)).toEqual({ error: expect.stringContaining('storage'), limit: 1000 })
  })

  it('blocks everything once full, including a single byte', () => {
    expect(storageCapError(small, 1000, 1)).not.toBeNull()
  })

  it('never caps an unlimited tier', () => {
    expect(storageCapError(selfhost, 1e15, 1e9)).toBeNull()
  })
})

describe('formatBytes', () => {
  it('scales to the largest fitting unit', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2 * 1024 ** 3)).toBe('2 GB')
    expect(formatBytes(1536)).toBe('1.5 KB')
  })
})

describe('quotaCrossing', () => {
  const LIMIT = 2500 // near = 2000

  it('flags the ingest that crosses 80%', () => {
    expect(quotaCrossing(1990, 2010, LIMIT)).toBe('near')
    expect(quotaCrossing(1999, 2000, LIMIT)).toBe('near')
  })

  it('flags the ingest that crosses 100%', () => {
    expect(quotaCrossing(2490, 2510, LIMIT)).toBe('reached')
    expect(quotaCrossing(2499, 2500, LIMIT)).toBe('reached')
  })

  it('prefers reached when a single ingest blows past both thresholds', () => {
    expect(quotaCrossing(10, 3000, LIMIT)).toBe('reached')
  })

  it('returns null when no threshold is crossed', () => {
    expect(quotaCrossing(100, 200, LIMIT)).toBeNull() // below near
    expect(quotaCrossing(2100, 2200, LIMIT)).toBeNull() // already past near, below limit
    expect(quotaCrossing(2600, 2700, LIMIT)).toBeNull() // already over (cap rejects anyway)
  })
})

describe('quotaWarningText', () => {
  it('reached: states the limit and an upgrade link without opt-out copy', () => {
    const text = quotaWarningText('Joris', 'reached', 2510, 2500, 'https://app.kinora.dev/settings/workspace')
    expect(text).toContain('hit its monthly free limit of 2,500')
    expect(text).toContain('https://app.kinora.dev/settings/workspace')
    expect(text).not.toContain('turn off')
  })

  it('near: states usage out of the limit and where to disable it', () => {
    const text = quotaWarningText(null, 'near', 2000, 2500, 'x')
    expect(text).toContain('2,000 of its 2,500')
    expect(text).toContain('turn off this 80% email')
  })
})

describe('usageEmailEnabled', () => {
  it('lets every tier disable the 80% email', () => {
    expect(usageEmailEnabled('free', 'near', { usageNearEmailEnabled: false })).toBe(false)
    expect(usageEmailEnabled('team', 'near', { usageNearEmailEnabled: false })).toBe(false)
  })

  it('keeps the free 100% email enabled but lets paid plans disable it', () => {
    expect(usageEmailEnabled('free', 'reached', { usageLimitEmailEnabled: false })).toBe(true)
    expect(usageEmailEnabled('team', 'reached', { usageLimitEmailEnabled: false })).toBe(false)
  })
})

describe('pickResultsMeter', () => {
  const filter = (name: string) => ({ conjunction: 'and', clauses: [{ property: 'name', operator: 'eq', value: name }] })

  it('reads the meter fed by the test_results event', () => {
    const items = [
      { consumed_units: 5, credited_units: 0, meter: { filter: filter('other_event') } },
      { consumed_units: 27_997, credited_units: 50_000, meter: { filter: filter('test_results') } },
    ]
    expect(pickResultsMeter(items)).toEqual({ consumed: 27_997, credited: 50_000 })
  })

  it('returns null when the customer has no such meter', () => {
    expect(pickResultsMeter([])).toBeNull()
    expect(pickResultsMeter([{ consumed_units: 5, credited_units: 0, meter: { filter: filter('other_event') } }])).toBeNull()
  })
})

describe('overageCents', () => {
  const price = { unitAmount: 0.4, capAmount: null, currency: 'usd' }

  it('charges only the units past the included credits', () => {
    expect(overageCents({ consumed: 55, credited: 50 }, price)).toBeCloseTo(2)
    expect(overageCents({ consumed: 40, credited: 50 }, price)).toBe(0)
  })

  it('stops at the price cap', () => {
    expect(overageCents({ consumed: 1_000_000, credited: 50_000 }, { ...price, capAmount: 10_000 })).toBe(10_000)
  })
})
