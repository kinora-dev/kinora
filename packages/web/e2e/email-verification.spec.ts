import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { login, stubMe } from './helpers'

// stubMe's route.fetch() can still be in flight on a user.me refetch when the test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const resendButton = (page: Page) => page.getByRole('button', { name: 'Resend verification email' })

test('mailer enabled + unverified: shows Not verified badge and resend button', async ({ page }) => {
  await stubMe(page, { mailerEnabled: true, emailVerified: false })
  await login(page)
  await page.goto('/settings')
  await expect(page.getByText('Not verified', { exact: true })).toBeVisible()
  await expect(resendButton(page)).toBeVisible()
})

test('resend starts a cooldown: button disables and counts down', async ({ page }) => {
  await stubMe(page, { mailerEnabled: true, emailVerified: false })
  await login(page)
  await page.goto('/settings')
  await resendButton(page).click()
  const countingDown = page.getByRole('button', { name: /Resend in \d+s/ })
  await expect(countingDown).toBeVisible()
  await expect(countingDown).toBeDisabled()
})

test('mailer enabled + verified: shows Verified badge, no resend button', async ({ page }) => {
  await stubMe(page, { mailerEnabled: true, emailVerified: true })
  await login(page)
  await page.goto('/settings')
  await expect(page.getByText('Verified', { exact: true })).toBeVisible()
  await expect(resendButton(page)).toHaveCount(0)
})

test('mailer disabled: no verification badge or resend button', async ({ page }) => {
  await stubMe(page, { mailerEnabled: false })
  await login(page)
  await page.goto('/settings')
  await expect(page.getByText(/^(Verified|Not verified)$/)).toHaveCount(0)
  await expect(resendButton(page)).toHaveCount(0)
})
