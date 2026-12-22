import { expect, test } from '@playwright/test'

test.describe.serial('signup', () => {
  test('creates the account', () => {
    expect(1).toBe(2)
  })

  test('confirms the email', () => {})
})
