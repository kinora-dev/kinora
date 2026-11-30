import { expect, test } from '@playwright/test'
import { createApiToken, findFailingRun, findTwoRuns, login, postRun, runOf, scanPage, testOf } from './helpers'

test.beforeEach(async ({ page }) => {
  await login(page)
})

test('tests page surfaces windowed flakiness stats', async ({ page }) => {
  const { slug } = await findTwoRuns(page)
  await page.goto(`/projects/${slug}/tests`)

  await expect(page.getByText('New flakiness').first()).toBeVisible()
  await expect(page.getByText('New failures').first()).toBeVisible()
  await expect(page.getByText(/over the last \d+ runs/).first()).toBeVisible()
  await scanPage(page)
})

test('tests page filters flaky and broken tests', async ({ page }) => {
  const { slug } = await findTwoRuns(page)
  await page.goto(`/projects/${slug}/tests`)

  await page.getByRole('button', { name: 'Broken', exact: true }).click()
  await expect(page).toHaveURL(/show=broken/)
  await expect(page.locator('[data-health="flaky"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Flaky', exact: true }).click()
  await expect(page).toHaveURL(/show=flaky/)
  await expect(page.locator('[data-health="broken"]')).toHaveCount(0)
})

test('tests page reads links shared before flaky / broken', async ({ page }) => {
  const { slug } = await findTwoRuns(page)
  await page.goto(`/projects/${slug}/tests?unstable=false`)

  await expect(page).toHaveURL(/show=all/)
  await expect(page).not.toHaveURL(/unstable=/)
  await expect(page.getByRole('button', { name: 'All tests' })).toHaveClass(/border-foreground/)
})

test('tests page groups failures into top failure causes', async ({ page }) => {
  const { slug } = await findFailingRun(page)
  await page.goto(`/projects/${slug}/tests`)

  await expect(page.getByText('Top failure causes')).toBeVisible()
  // Expanding a cluster reveals its sample and the tests it hits.
  await page.getByRole('button', { name: /\d+ tests?/ }).first().click()
  await expect(page.getByText(/Affected tests?/).first()).toBeVisible()
})

// A flake that waits out a 30s timeout before its retry passes costs more CI than one that retries in 200ms.
test('ranks flaky tests by the CI time their failed attempts lose', async ({ page }) => {
  const token = await createApiToken(page)
  const slug = `lost-${Date.now()}`
  const FILE = 'tests/checkout.spec.ts'
  const run = (cheap: number, costly: number, flaky: boolean) => [
    { ...testOf(FILE, 'cheap flake', flaky ? 'flaky' : 'expected'), duration: cheap },
    { ...testOf(FILE, 'costly flake', flaky ? 'flaky' : 'expected'), duration: costly },
  ]
  for (let i = 0; i < 4; i++) {
    const flaky = i === 2
    await postRun(page, token, runOf(slug, new Date(Date.now() - (4 - i) * 3_600_000), run(flaky ? 300 : 100, flaky ? 31_000 : 1000, flaky)))
  }

  await page.goto(`/projects/${slug}/tests?show=flaky`)
  const rows = page.getByRole('link').filter({ hasText: /flake/ })
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('costly flake')
  await expect(rows.first()).toContainText('30.0s')
  await expect(rows.last()).toContainText('200ms')
  await expect(page.getByTestId('flaky-lost')).toContainText('30.2s')
})
