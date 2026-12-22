import { test as base, expect } from '@playwright/test'

const test = base.extend<object, { server: void }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured argument
  server: [async ({}, use) => {
    await use()
    throw new Error('server did not stop')
  }, { scope: 'worker', auto: true }],
})

test('fails', () => {
  expect(1).toBe(2)
})

// Runs in a fresh worker, whose teardown error then belongs to no test.
test('passes', () => {})
