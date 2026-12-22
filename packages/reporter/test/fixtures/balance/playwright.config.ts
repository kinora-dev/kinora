import process from 'node:process'
import { defineConfig } from '@playwright/test'

// Nested sharded runs launched by test/balance.test.ts, without a browser.
export default defineConfig({
  testDir: '.',
  outputDir: process.env.BALANCE_OUTPUT_DIR,
  reporter: [['line'], ['../../../src/index.ts', { project: { slug: 'web-app' }, balanceShards: true }]],
  projects: [
    { name: 'setup', testMatch: 'setup.check.ts' },
    { name: 'files', testMatch: 'file-*.check.ts', dependencies: ['setup'] },
    { name: 'parallel', testMatch: 'parallel.check.ts', fullyParallel: true, repeatEach: 2 },
  ],
})
