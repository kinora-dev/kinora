import process from 'node:process'
import { defineConfig } from '@playwright/test'

// Run by e2e/report.spec.ts to record a real HTML report with the installed Playwright.
export default defineConfig({
  testDir: '.',
  testMatch: '*.flow.ts',
  retries: 1,
  workers: 1,
  outputDir: `${process.env.REPORT_RUN_DIR}/test-results`,
  reporter: [['html', { outputFolder: `${process.env.REPORT_RUN_DIR}/playwright-report`, open: 'never' }]],
  use: { trace: 'on' },
  projects: [{ name: 'chromium' }],
})
