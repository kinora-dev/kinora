import { expect, test } from '@playwright/test'

test.describe('checkout', () => {
  test('pays with a card', async ({ page }) => {
    await page.setContent('<button onclick="this.textContent = \'Paid\'">Pay now</button>')
    await page.getByRole('button', { name: 'Pay now' }).click()
    await expect(page.getByRole('button', { name: 'Paid' })).toBeVisible()
  })

  // Fails on both attempts, so the report holds two traces for it.
  test('applies a coupon', async ({ page }) => {
    await page.setContent('<main><h1>Coupon</h1><button>Apply</button></main>')
    await expect(page.getByText('10% off')).toBeVisible({ timeout: 500 })
  })
})
