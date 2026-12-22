---
title: Flaky and broken tests
description: How kinora tells a flaky test from a broken one, with or without retries.
---

The Tests and Components pages of a project flag each test (or story) that needs a look as
**Flaky** or **Broken**, over its last 20 runs. Hover the badge to see why; the page of a test
shows the same reason under its rates.

The two call for different actions:

- A **flaky** test passes and fails on the same code. Stabilize it, or quarantine it while you do
  so the rest of the suite stays readable.
- A **broken** test fails and keeps failing: a change broke it. Fix the code or the test.
  Quarantining it would hide a real failure.

## Flaky

A test is flaky when, over its last 20 runs, it:

1. **Passed and failed on the same commit.** The code did not change, the outcome did: the
   surest sign. It shows up when CI runs a commit more than once, for example a rerun, or a branch
   and its pull request building the same commit. kinora needs the commit of each run: the
   [reporter](/guides/reporter/) and the [CLI](/guides/cli/) read it from the CI environment.
2. **Needed a retry to pass.** This is Playwright's own `flaky` status (and Vitest's, with
   `retry` set): the test failed, then passed on a retry within the same run. A test that failed,
   then passed when you re-ran its shard in CI counts too: kinora keeps it as flaky, and marks it
   "passed on re-run" in the PR comment (see [Sharded runs](/guides/reporter/#sharded-runs)).
3. **Keeps flipping between pass and fail**, at least 3 times. Vitest runs without retries by
   default, so a flaky test there never gets a `flaky` status: it passes one run and fails the
   next. One bad run between two good ones is not enough, since that is often a regression the
   next commit fixed.

## Broken

A test is broken when its latest run failed and it is not flaky, or when it failed its last 3
runs (even if it flaked before, it no longer passes). The page of the test links to the first
failing run of that streak and names its commit, where the breakage started.

## What a flaky test costs

Each flaky test shows the CI time it **lost** over its last 20 runs: the time its failed attempts
took. For a result that passed on a retry, that is its time beyond the test's usual pass (the
median of its runs that passed at once), so a flake that waits out a 30s timeout before its retry
passes costs 30s. A result that failed outright counts whole. The Tests page adds them up as
**Lost to flakiness** and lists the flaky tests that lose the most first, so the expensive ones get
fixed first.

## New failures and new flakiness

On top of that, the Tests page marks a test **New failure** or **New flakiness** when it started
failing or flaking in its last 5 runs, without doing so before. These are the ones a recent
change most likely caused.

## Filters

Each page filters on **Needs attention** (flaky or broken, the default of the Tests page),
**Flaky**, or **Broken**. The filter is part of the URL, so a copied link opens the same list.

[Coding agents](/guides/mcp/) read the same verdicts: `test_history` and `component_health` return
a `health` of `stable`, `flaky` or `broken` with its reason.

## Quarantine in CI

Quarantining a test in the dashboard marks it everywhere kinora shows it. To also keep it from
failing your pipeline while someone stabilizes it, turn on `quarantine` in the
[reporter](/guides/reporter/):

```ts
reporter: [['@kinora/reporter', { project: { slug: 'web-app' }, quarantine: true }]]
```

Quarantined tests still run and upload, so their history keeps going. When they are the only ones
to fail, Playwright exits with a success code and the reporter names them in the log. Playwright's
own summary still counts them as failed.

The run stays failed when anything else went wrong:

- another test failed, or was flaky with `failOnFlakyTests` on;
- an error happened outside the tests (global setup or teardown, worker crash, `maxFailures`);
- the quarantined failure kept other tests from running: the rest of its serial group, or the
  projects that depend on it;
- kinora could not be reached, or `KINORA_TOKEN` is missing, as on pull requests from forks.

It works with [direct shard uploads](/guides/reporter/#sharded-runs), each shard deciding for
itself. It does not with `--reporter=blob`, which replaces the reporter in the test jobs. The
[commit status](/guides/pr-comments/#commit-status) does not take the quarantine into account: a
quarantined test failing on the PR but not on the base branch still turns it red.

### Skip them instead

To leave quarantined tests out of the blocking job altogether, write the quarantine as a Playwright
[test list](https://playwright.dev/docs/test-cli#test-list) with the [CLI](/guides/cli/#quarantine),
then run them in a job that cannot fail the pipeline:

```yaml
- run: npx @kinora/cli quarantine --project web-app --out quarantine.txt
  env:
    KINORA_TOKEN: ${{ secrets.KINORA_TOKEN }}

# Blocking: everything but the quarantined tests.
- run: npx playwright test --test-list-invert quarantine.txt

# Not blocking: the quarantined tests still run and upload, so their history keeps going.
- run: npx playwright test --test-list quarantine.txt --pass-with-no-tests
  continue-on-error: true
```

Keep running them: a quarantined test that passes again over its next runs shows up as stable,
which tells you when to lift the quarantine. An expired quarantine is no longer listed.

With [balanced shards](/guides/cli/#balanced-shards), see the [sharded workflow](/guides/cli/#with-balanced-shards).

### The pinned trace

Quarantining a test also pins the trace of its latest failure, or of the first failure uploaded
after, if it has no trace yet. The test's page links to it for as long as the quarantine lasts,
even after retention removed the run, so you can check a fix against the original failure. The
pinned trace counts toward your storage and is deleted when the quarantine is lifted or expires.

A run also records how many workers Playwright used, shown on the run page: a test that flips
after a change of parallelism in CI points at a race rather than at the code.

