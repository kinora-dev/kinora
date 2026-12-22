import { test } from '@playwright/test'

test('alone', () => {})
test('slow', () => {})

test.describe('group', () => {
  test('inside', () => {})
})

test.describe.serial('in order', () => {
  test('first', () => {})
  test('second', () => {})
})
