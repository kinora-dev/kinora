import { test } from '@playwright/test'

test('one', () => {})
test.skip('skipped', () => {})

test.describe.parallel('split', () => {
  test('left', () => {})
  test('right', () => {})
})
