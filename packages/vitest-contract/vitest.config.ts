import process from 'node:process'
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

function browser() {
  return { enabled: true, headless: true, provider: playwright(), instances: [{ browser: 'chromium' as const }], trace: 'on' as const }
}

// The reporter is loaded from source, so the contract test needs no prior build.
export default defineConfig({
  test: {
    reporters: ['default', ['../vitest-reporter/src/index.ts', { project: { slug: 'contract' } }]],
    projects: [
      { test: { name: 'unit', include: ['src/**/*.unit.ts'] } },
      {
        // On the project itself: Vitest 4 does not pass a root-level `define` to browser projects.
        define: { __SWATCH__: JSON.stringify(process.env.SWATCH ?? 'rgb(79, 70, 229)') },
        test: { name: 'browser', include: ['src/**/*.browser.test.ts'], browser: browser() },
      },
      {
        plugins: [storybookTest({ configDir: '.storybook' })],
        optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
        // Storybook 11 turns off browser file writes unless allowed, which traces and screenshots need.
        test: { name: 'storybook', browser: { ...browser(), api: { allowWrite: true } } },
      },
    ],
  },
})
