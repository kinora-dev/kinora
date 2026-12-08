<p align="center">
  <img src=".github/assets/icon.png" width="128" height="128" alt="kinora">
</p>

<h1 align="center">kinora</h1>

<p align="center">
  A dashboard for your browser tests, across projects and over time.<br>
  Playwright, Vitest browser mode and Storybook, with the full Playwright trace viewer built in.
</p>

<p align="center">
  <a href="https://kinora.dev">Website</a> ·
  <a href="https://demo.kinora.dev">Live demo</a> ·
  <a href="https://docs.kinora.dev">Docs</a> ·
  <a href="https://kinora.dev/trace">Open a trace</a> ·
  <a href="https://app.kinora.dev">Cloud</a>
</p>

<p align="center">
  <a href="https://github.com/kinora-dev/kinora/releases/latest"><img src="https://img.shields.io/github/v/release/kinora-dev/kinora?label=release" alt="Latest GitHub release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-FSL--1.1--MIT-blue" alt="License: FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/Playwright-2EAD33?logo=playwright&logoColor=white" alt="Playwright">
</p>

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme-hero-dark.png">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/readme-hero-light.png">
    <img alt="kinora dashboard showing pass rates, trends and per-run history across projects" src=".github/assets/readme-hero-light.png" width="900">
  </picture>
</p>

Playwright ships a great HTML report for a single run. kinora sits one level up: push every CI run to a kinora server and get one place to track pass rates, spot trends, tell flaky tests from broken ones, and follow accessibility violations over time. Failing tests get a **View trace** button that opens the full Playwright trace (DOM, timeline, network, console) right in the dashboard.

## Send your tests

Add the [reporter](https://docs.kinora.dev/guides/reporter/) to your Playwright config, it uploads at the end of every run:

```ts
// playwright.config.ts
export default defineConfig({
  reporter: [['@kinora/reporter', { project: { slug: 'web-app' } }]],
  // enable tracing so View trace works
  use: { trace: 'on-first-retry' },
})
```

```bash
KINORA_TOKEN=<token> npx playwright test
```

Using **Vitest browser mode or Storybook**? [`@kinora/vitest-reporter`](https://docs.kinora.dev/guides/vitest/) does the same from `vitest.config.ts`, and each story shows up on the Components page:

```ts
// vitest.config.ts
export default defineConfig({
  test: {
    reporters: ['default', ['@kinora/vitest-reporter', { project: { slug: 'web-app' } }]],
  },
})
```

Git and CI metadata are filled in automatically on GitHub Actions, GitLab CI and Bitbucket Pipelines, and the run can [comment on the pull request](https://docs.kinora.dev/guides/pr-comments/). No reporter? [`@kinora/cli`](https://docs.kinora.dev/guides/cli/) uploads an existing `results.json`, bulk-imports a backlog of past reports, [balances CI shards](https://docs.kinora.dev/guides/cli/#balanced-shards) by past durations and [skips quarantined tests](https://docs.kinora.dev/guides/cli/#quarantine). Self-hosting? Point any of them at your server with `KINORA_URL`.

## Desktop app

[Download](https://github.com/kinora-dev/kinora/releases/latest) for macOS, Windows or Linux. It signs into your account and opens on the latest run's failures, re-runs a failing test locally, and opens any local `trace.zip` without an account, a self-contained replacement for `playwright show-trace`. See the [desktop guide](https://docs.kinora.dev/guides/desktop/).

## Debug from your agent

Point a coding agent at your kinora data with [`@kinora/mcp`](https://docs.kinora.dev/guides/mcp/): it serves the last run's failures (error, `file:line`, trace) plus per-test history, so the agent can go straight to the fix.

## Self-hosting

One `docker compose` brings up the whole stack (Postgres + server + dashboard, single origin, local-FS artifacts). The images are prebuilt for amd64 and arm64 (`ghcr.io/kinora-dev/kinora-server`, `ghcr.io/kinora-dev/kinora-web`), so there is nothing to clone or compile. See the [self-hosting docs](https://docs.kinora.dev/self-hosting/).

## Development

```bash
pnpm install

# 1. database (from packages/server)
cp .env.example .env
docker compose up -d            # Postgres on :5436
pnpm migrate latest             # create tables
pnpm db:seed                    # seed a demo account + data, prints login + an API token

# 2. web env (from packages/web)
cp .env.example .env

# 3. dev servers (from the repo root, or `portcall up` to run all three)
pnpm dev:server                 # server on :3000
pnpm dev:web                    # dashboard on :5173
pnpm dev:viewer                 # trace viewer on :5174
```

Open http://localhost:5173 and sign in with the seeded credentials (`demo@kinora.dev` / `password123`). See [CONTRIBUTING.md](CONTRIBUTING.md) to go further.

## License

Fair source. The deployable product (`server`, `web`, `desktop`) is [FSL-1.1-MIT](LICENSE), the client libraries you embed (`reporter`, `vitest-reporter`, `cli`, `mcp`, `core`, `ui`) and the trace viewer are MIT. The trace engine under `packages/trace-viewer/src/core` and `src/sw` is vendored from [microsoft/playwright](https://github.com/microsoft/playwright) (Apache-2.0).
