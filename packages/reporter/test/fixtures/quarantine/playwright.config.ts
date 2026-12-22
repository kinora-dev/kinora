import process from 'node:process'
import { defineConfig } from '@playwright/test'

// Nested runs launched by test/quarantine.test.ts, without a browser.
export default defineConfig({
  testDir: '.',
  testMatch: process.env.QUARANTINE_FILES!.split(','),
  outputDir: process.env.QUARANTINE_OUTPUT_DIR,
  reporter: [['line'], ['../../../src/index.ts', { project: { slug: 'web-app' }, quarantine: true }]],
})
