import { expect, test } from '@playwright/test'

test('passes', () => {})

test.skip('skipped on purpose', () => {})

test('skipped while running', () => {
  test.skip(true, 'not here')
})

test.describe('checkout', () => {
  test('pays › with a card', () => {
    expect(1).toBe(2)
  })
})
