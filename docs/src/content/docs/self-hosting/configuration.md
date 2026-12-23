---
title: Configuration
description: The environment variables of a self-hosted kinora, set in the .env of the Docker Compose bundle.
---

Self-host is configured entirely through `.env` (read by `docker-compose.yml`). Copy
`.env.example` to `.env` and edit it. The whole file is passed to the server, so any other variable
of the [environment reference](/reference/environment/) (rate limits, log level, SSL to the
database) works there too.

## Required

| Variable | Notes |
| --- | --- |
| `PUBLIC_URL` | The URL users reach kinora at. Drives links, cookies, and artifact URLs. Default `http://localhost:8080`. Server-side only: changing it needs a restart, not a rebuild. |
| `AUTH_SECRET` | Session secret. Generate one: `openssl rand -hex 32`. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Database credentials. |

## Server & networking

| Variable | Default | Notes |
| --- | --- | --- |
| `KINORA_VERSION` | `latest` | Image tag to run. Pin a version (e.g. `0.1.0`) to control upgrades. |
| `WEB_PORT` | `8080` | Host port the web container binds to. Match `PUBLIC_URL`. |
| `POSTGRES_PORT` | `5432` | Postgres port. `POSTGRES_HOST` is set to the compose service automatically. |
| `KINORA_CLOUD` | `false` | Keep `false` for self-host: no billing, every feature unlimited. |
| `COOKIE_DOMAIN` | *(empty)* | Leave empty for single-origin (host-only cookie). |
| `KINORA_SHARD_TIMEOUT_MINUTES` | `120` | How long a [sharded run](/guides/reporter/#sharded-runs) waits for its missing shards before it is closed as incomplete. |

## Retention (optional)

Nothing is deleted by default. Traces are what fills the disk, so start with
`KINORA_ARTIFACT_RETENTION_DAYS`: it deletes the stored files but keeps the runs, so pass rates,
trends and flaky history stay intact. The tests of those runs show "Trace expired" instead of a
trace link.

| Variable | Default | Notes |
| --- | --- | --- |
| `KINORA_ARTIFACT_RETENTION_DAYS` | `0` | Delete stored traces, screenshots and videos older than N days, keep the runs. `0` = never. |
| `KINORA_RETENTION_DAYS` | `0` | Delete whole runs older than N days, history included. `0` = never. |
| `KINORA_KEEP_LAST_RUNS` | `0` | Keep only the N newest runs of each project. `0` = unlimited. |

They combine: a run is deleted when either of the last two says so.

```bash
# traces for 14 days, runs for 180 days, at most 500 runs per project
KINORA_ARTIFACT_RETENTION_DAYS=14
KINORA_RETENTION_DAYS=180
KINORA_KEEP_LAST_RUNS=500
```

The server sweeps at startup, then every 24 hours, while at least one of them is set. To sweep right
away:

```bash
docker compose exec server node dist/scripts/purge-expired-runs.mjs
```

The trace [pinned by a quarantine](/guides/flaky-tests/#the-pinned-trace) is kept as long as the
quarantine lasts.

## Email (optional)

Enables email verification, password reset, invitations, and alert emails. Any SMTP provider
works (Resend, Brevo, SES, self-hosted). Leave `SMTP_HOST` empty to disable all email flows.

| Variable | Default | Notes |
| --- | --- | --- |
| `SMTP_HOST` | *(empty)* | SMTP server host. Empty disables email. |
| `SMTP_PORT` | `587` | SMTP port. |
| `SMTP_USER` / `SMTP_PASS` | *(empty)* | SMTP credentials. |
| `SMTP_FROM` | *(example)* | From address, e.g. `kinora <no-reply@example.dev>`. |

## Social login (optional)

Leave empty to use email + password only.

| Variable | Notes |
| --- | --- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth. |

## Slack (optional)

Slack [alerts](/guides/alerts/) work without any of this: paste the URL of a Slack incoming webhook
in the project's settings. To get a **Connect Slack** button instead, create a Slack app with the
`incoming-webhook` scope and the redirect URL `<PUBLIC_URL>/api/slack/callback`, then add:

| Variable | Notes |
| --- | --- |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | Credentials of your Slack app. Not in `.env.example`: add them to your `.env`. |

## Artifact storage (optional)

Leave the `S3_*` variables empty to store `trace.zip` on a local volume (the default). Set all
five to use an S3-compatible store instead. See [Storage & artifacts](/self-hosting/storage/).

| Variable | Notes |
| --- | --- |
| `S3_ENDPOINT` | S3-compatible endpoint URL. |
| `S3_REGION` | Region. |
| `S3_BUCKET` | Bucket name. |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Credentials. |
