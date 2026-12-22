# kinora

Guidance for agents in this repo. Shared stack conventions are imported above; everything below is kinora-specific and overrides the profile where they differ.

## What this is

kinora is a dashboard for browser test reports (Playwright, plus Vitest browser mode and Storybook through `@kinora/vitest-reporter`) across projects and over time, with an embedded Playwright trace viewer. CI runs push results to a kinora server (cloud or self-hosted); the dashboard tracks pass rates, trends and flaky tests.

pnpm workspace, Node 26, ESM-only except `desktop`. `server`, `web` and `desktop` are FSL-1.1-MIT; the libs and `trace-viewer` are MIT.

## Commands

```bash
pnpm build / typecheck / lint / test  # workspace-wide; `test` skips the server (it has no `test` script)
pnpm test:integration                 # @kinora/server only, needs Postgres on :5436
pnpm test:e2e                         # trace-viewer, ui (component + visual, needs Docker) and web
pnpm --filter @kinora/core exec vitest run -t "name"
```

Web e2e boots its own server + web on dedicated ports against the `kinora_e2e` DB (`packages/web/playwright.config.ts`); it only needs Postgres up.

Server database, from `packages/server` (`.env` from `.env.example`, Postgres from its `docker-compose.yml` on :5436): `pnpm migrate`, `pnpm db:seed` (prints the demo login and an API token), `pnpm db:seed:market`, `pnpm db:reset:e2e`. To measure heavy reads at scale: `pnpm db:seed:perf` then `pnpm bench:reads`. The other scripts in its `package.json` are retention and cloud cron jobs.

Migrations are hand-written knex files in `packages/server/migrations/`; there is no `drizzle.config.ts`. A schema change is an edit in `src/db/schemas/` plus a matching migration.

Dev servers (portcall): server :3000, web :5173, trace-viewer :5174, website :5178, docs :5179, Postgres :5436.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, build, unit, integration, e2e (sharded with the reporter's `balanceShards`, planned by production) and component tests, plus the docs and website builds. Build runs before tests because published packages resolve cross-package types through their build output.

## Architecture

### Ingest and test identity

A result travels: Playwright run -> reporter or CLI -> `@kinora/core` normalize -> POST `/api/v1/runs` -> Postgres -> tRPC `dashboard` router -> `@kinora/web`. trace.zip artifacts take a parallel path through the `Storage` interface (`server/src/lib/storage.ts`, local FS or S3).

- `@kinora/core` is the contract layer: zod schemas in `src/contracts/`, pure helpers in `src/lib/`. jsonb columns are typed from these via `.$type<>()`.
- `makeTestKey(file, titlePath, projectName)` (`core/src/lib/test-key.ts`) is the cross-run identity. The reporter (`identity()` in `reporter/src/index.ts`) and the CLI (via `normalize`) must produce the same key or history breaks.
- This repo's own suites (`web`, `trace-viewer`, `ui`) are uploaded nightly to production projects. `file` is relative to the Playwright `testDir`, so moving a `testDir`, renaming a Playwright project or moving/renaming a spec gives every affected test a new key, and the old entries never go away. Avoid it, and call it out when needed so the production project can be reset.
- Those suites record accessibility without asserting (`scanA11y` via the `ui` fixture and `scanPage` in `web/e2e/helpers.ts`). Keep them non-blocking, and add `scanPage` to an existing test rather than a new one (a new test is a new identity).
- `@kinora/vitest-reporter` relies on experimental Vitest artifacts and Storybook metadata. `packages/vitest-contract` pins the oldest supported Vitest (4.1) to catch breaking upgrades on Renovate pull requests.
- `SCHEMA_VERSION` (`core/src/contracts/kinora.ts`) is enforced by read clients such as `@kinora/mcp`. Bump it only for breaking read-shape changes, never for additive optional fields.

### Server

Hono app (`server/src/app.ts`) with three auth paths, all better-auth:

1. Public REST API at `/api/v1` (`src/public-api/`), API-key `Bearer` auth: ingest for the reporter/CLI, plus read routes used by `@kinora/mcp`. Reads share `src/reports/queries.ts` with the tRPC router.
2. tRPC dashboard API at `/trpc` (`src/router/`), session cookie; every query is scoped to the session user's projects.
3. OAuth device grant for the desktop app (client id `kinora-desktop`, approved at `WEB_ORIGIN/device`).

Route order in `app.ts` matters: `/artifacts/*` with permissive CORS is registered before `secureHeaders` / global CORS so the viewer's service worker can fetch cross-origin.

`KINORA_CLOUD` switches between cloud (Polar billing, plan limits and retention in `src/billing/`, swept by external crons) and self-host (everything unlocked, retention from env, swept daily in-process). Feedback is cloud-only. SMTP, social login and S3 are optional: empty env disables them.

Environment incidents: a run whose failures come from the app under test being down gets `run.incident` (`core/src/lib/incident.ts`; a manual `incident_decision` is never overridden). It stays in run lists but is left out of histories, health, failure clusters (`countedRuns` in `reports/queries.ts`) and regression baselines (`latestRunId` in `reports/regression.ts`). A new verdict query over a project's runs should leave it out too.

### Frontend and `@kinora/ui`

`web` imports `AppRouter` as a type from `@kinora/server`. Build-time config is `VITE_KINORA_*`, validated in `vite.config.ts`.

`@kinora/ui` is the shadcn-vue design system shared by `web` and `trace-viewer`.

- A story is a named export of a `*.story.ts` next to its component (id `<file>/<export>`); component tests in `packages/ui/tests/components/` import `test` from `tests/fixtures.ts`.
- Visual tests (`tests/visual/`) only run through `pnpm --filter @kinora/ui test:visual`, inside the Playwright Docker image. After an intended change, regenerate with `test:visual:update` and commit the images; never update them with a local browser.
- A wrapper around a Reka component must bind `useForwardProps(...)`, never raw `props` / `delegatedProps` (Vue casts absent booleans to `false`, overriding Reka's defaults). `tests/forward-props.test.ts` enforces it, including on freshly generated shadcn-vue components.

### Trace viewer

`packages/trace-viewer` vendors Playwright's trace engine (Apache-2.0) in `src/core/` and `src/sw/`, wrapped by kinora's Vue UI in `src/ui/`. Served under `/trace/` in prod.

- Never edit or lint the vendored code (`src/core/**`, `src/sw/**`, `src/sw-main.ts`, `public/sw.bundle.js`, `public/console-api.bundle.js`).
- The engine refuses traces newer than the vendored format, so Playwright must stay current. The Playwright Update workflow (`.github/workflows/playwright-update.yml`) is the only thing that bumps it (Renovate excludes it): it re-vendors via `pnpm vendor:playwright-trace` and opens a pull request. Merge and release those quickly; manual steps are in `packages/trace-viewer/README.md`.
- After re-vendoring, a running dev server serves a stale service worker: run `build:sw` and `build:console-api` (or `portcall restart trace-viewer`) before trusting local viewer tests.
- Fixtures in `public/fixtures/` come from `pnpm --filter @kinora/trace-viewer fixtures:generate`.
- Upstream's UI (`packages/trace-viewer/src/ui` in microsoft/playwright at the vendored tag) is the parity baseline. Go beyond it only when it clearly helps, and mark the deviation with a short comment so it is not "fixed back". Prefer vendoring upstream logic over rewriting it.

### Desktop app

`packages/desktop` is Electron: a local trace viewer plus an account dashboard.

- Main and preload are emitted as CommonJS (`dist/main.cjs`) so the preload can stay sandboxed.
- Renderers load from a loopback server (`src/server.ts`), never `file://`. It serves local zips with Range/206 support, which the trace service worker requires.
- The **Release** workflow is the global kinora release: bump root and `packages/desktop` `package.json` to the same version and push a commit whose subject is exactly `release: X.Y.Z`. It builds desktop assets, publishes the GHCR self-host images and leaves a draft GitHub Release to publish by hand.
- The branded DMG needs electron-builder >= 26 (older writers render a blank background on macOS 26).

### Deployment and side sites

- `packages/server/Dockerfile` and `packages/web/Dockerfile` build from the repo root. `selfhost/` is the single-origin bundle pulling the published GHCR images.
- `website/` (marketing) and `docs/` (https://docs.kinora.dev) are standalone Astro sites with their own lockfiles, outside the root workspace. The docs sidebar is hand-maintained in `docs/src/lib/nav.ts`. Update the matching docs page when user-facing behavior of the reporter, CLI, MCP, desktop app or self-host config changes.

## Required workflow

- Add tests when the change has behavior worth protecting; skip them for cosmetic or mechanical changes.
- Run `pnpm lint` plus the smallest useful validation (the touched package's `typecheck` and targeted tests; `server build` when migrations matter) and say exactly what ran.
- For dashboard or desktop UI behavior, smoke test in the running app with Playwright MCP.
- Libs build with `tsdown`; their in-repo `exports` point at `src/`, published ones at `dist/`.
