---
title: Alerts
description: Get notified on Slack, email, or a webhook when a run brings new failures or regressions.
---

Each project can send a notification when a run brings new failures or regressions. Alerts are
configured per project in the dashboard; there is nothing to add to your CI.

On cloud, alerts are a paid feature. **Self-host is unlimited** (`KINORA_CLOUD=false` turns every
feature on).

## Channels

A project can notify any combination of:

- **Slack** - click **Connect Slack**, then pick a channel. A self-hosted server without a
  [Slack app](/self-hosting/configuration/#slack-optional) asks for the URL of a Slack incoming
  webhook instead.
- **Email** - one or more addresses (needs SMTP configured on the server; see
  [Configuration](/self-hosting/configuration/) for the `SMTP_*` variables).
- **Webhook** - a custom HTTPS URL that receives a JSON payload, for wiring alerts into your own
  systems.

Workspace admins set them up in the project's settings.

## Policy

Each channel fires on one of three policies:

| Policy | Fires when |
| --- | --- |
| `always` | Every run, pass or fail. |
| `on-failure` | The run has any unexpected failure, or is a [sharded run](/guides/reporter/#sharded-runs) closed with shards missing. |
| `on-regression` | The run has a test that is **newly failing or newly flaky** versus the previous run. |

`on-regression` is the quiet default for a healthy suite: it stays silent while things are green
and only pings you when something actually breaks or starts flaking.

Whatever the policy, a channel also fires when a run fails again a
[failure cause](/guides/failure-triage/) someone marked resolved: the fix didn't hold. A pull
request's run never does, since its branch may not have the fix yet.

## What's in an alert

- The project name and a link to the run in the dashboard.
- The run's pass/fail counts.
- The lists of newly failing and newly flaky tests (capped, with an "and N more" overflow), each with
  its [code owners](/guides/failure-triage/#code-owners). Webhooks get the full lists, and the owners
  as `codeOwners: { "<test title>": ["@team"] }`.
- For a sharded run closed with shards missing, how many landed ("3 of 4 shards"). Webhooks get
  it as `incomplete: { landed, total }`.
- The failure causes marked resolved that the run fails again, each linked to its page with its
  known issue, once per resolution: a cause that keeps failing alerts once, until someone resolves
  it again. Webhooks get them as `regressedCauses: [{ title, tests, url, issueUrl }]`.
- For an [environment incident](/guides/environment-incidents/) (the app under test was down), one
  message naming the outage instead of the test lists, whatever the policy. Webhooks get it as
  `incident: { rule, reason, host }`.

[Quarantined](/guides/flaky-tests/#quarantine-in-ci) tests are left out of alerts: out of the
counts, the lists and the policy. A run where only quarantined tests fail doesn't fire `on-failure`.

A sharded run alerts once, when its last shard lands, or when it is closed as incomplete.

A run [cancelled before its end](/guides/reporter/) (marked **Interrupted**) never alerts: a newer
push usually superseded it. A run that hit its global timeout or stopped at its failure limit
(`maxFailures`, `bail`) still does.

Regressions are computed by comparing the run against the previous complete run on the same branch
(skipping environment incidents, runs cut short and sharded runs closed with shards missing), so an
alert distinguishes a fresh break from a test that was already red.

## Bulk-imported runs

Runs pushed via `kinora import` do **not** trigger alerts, so backfilling history from an archive
never floods your channels.
