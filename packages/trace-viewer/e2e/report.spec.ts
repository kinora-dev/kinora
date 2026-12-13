import { execFile } from 'node:child_process'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { BlobWriter, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js'

const run = promisify(execFile)
const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli')
const CONFIG = fileURLToPath(new URL('./fixtures/report-run/playwright.config.ts', import.meta.url))

// Zipped like a downloaded GitHub Actions artifact: the report folder's content at the root.
async function zipFolder(dir: string, target: string): Promise<void> {
  const writer = new ZipWriter(new BlobWriter('application/zip'))
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const file = join(entry.parentPath, entry.name)
      await writer.add(relative(dir, file), new Uint8ArrayReader(await readFile(file)))
    }
  }
  await writeFile(target, new Uint8Array(await (await writer.close()).arrayBuffer()))
}

// The report is recorded by the installed Playwright, so a change to the HTML report format fails
// here on the Playwright Update pull request.
test('lists the traces of a zipped HTML report and opens them', async ({ page }, testInfo) => {
  test.setTimeout(90_000)
  const dir = testInfo.outputPath('report-run')
  // One test fails on purpose, so Playwright exits non-zero.
  await run(process.execPath, [PLAYWRIGHT_CLI, 'test', '-c', CONFIG], { env: { ...process.env, REPORT_RUN_DIR: dir } }).catch(() => {})
  const zip = testInfo.outputPath('playwright-report.zip')
  await zipFolder(join(dir, 'playwright-report'), zip)

  await page.goto('/')
  await page.getByTestId('trace-file-input').setInputFiles(zip)
  await expect(page.getByRole('heading', { name: '3 traces in this report' })).toBeVisible()

  // Failed first: the two attempts of the coupon test, then the passing one.
  const rows = page.getByTestId('report-trace')
  await expect(rows).toHaveText([/checkout › applies a coupon(?!.*retry)/, /applies a coupon.*retry #1/, /pays with a card/])
  await expect(rows.first()).toContainText('checkout.flow.ts:')

  await page.getByRole('radio', { name: 'Passed 1' }).click()
  await expect(rows).toHaveCount(1)
  await page.getByRole('radio', { name: 'All 3' }).click()
  await page.getByPlaceholder('Filter by title, file or project').fill('coupon')
  await expect(rows).toHaveCount(2)

  await rows.first().click()
  await expect(page.getByTestId('action').filter({ hasText: /set content/i }).first()).toBeVisible()
  await expect(page.getByText('· applies a coupon')).toBeVisible()

  // Back returns to the list, Forward reopens the trace.
  await page.goBack()
  await expect(rows).toHaveCount(2)
  await page.goForward()
  await expect(page.getByTestId('action').first()).toBeVisible()

  await page.getByTestId('back-to-report').click()
  await expect(page.getByRole('heading', { name: '3 traces in this report' })).toBeVisible()
  await page.getByPlaceholder('Filter by title, file or project').fill('')
  await rows.last().click()
  await expect(page.getByTestId('action').filter({ hasText: 'Click' }).first()).toBeVisible()
})
