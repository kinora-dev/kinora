---
title: Desktop app
description: A local Playwright trace viewer plus an account dashboard, in one Electron app.
---

The kinora desktop app is two things in one shell:

- **Local trace viewer** - open any local `trace.zip` with no account and no server. A
  self-contained replacement for `playwright show-trace`.
- **Account dashboard** - sign in to kinora cloud and open straight on the latest run's
  failures.

## Download

Grab the latest build for your platform from the
[releases page](https://github.com/kinora-dev/kinora/releases/latest):

- **macOS** - `.dmg` for Apple Silicon and Intel, signed and notarized.
- **Windows** - `.exe` installer.
- **Linux** - `AppImage`.

It auto-updates from there: new versions download in the background and install on restart. The
Windows and Linux builds are currently unsigned, so your OS may warn on first launch.

## What you can do

From a failing test in the account dashboard:

- **Re-run it locally** with your repo's own Playwright (never auto-installs; falls back to
  `npx --no-install`), and open the resulting trace inline. Turn on **Watch** to re-run it each
  time you save a source file.
- **Fix it with a local agent**: see [below](#fix-a-test-with-claude-code).
- **Jump to the source** in your editor at the failing `file:line` (`code` and forks; override
  with `KINORA_EDITOR_CMD`).
- **Copy a ready-to-paste AI prompt** describing the failure.
- **Open the full trace** inline - the same embedded Playwright trace viewer as the web
  dashboard.

Re-running, opening in the editor and fixing need the project linked to its local checkout first:
**Link folder** in the header.

## Fix a test with Claude Code

**Fix** hands the failing test to the [Claude Code](https://code.claude.com/docs) CLI installed on
your machine, with its error and, when the run has a trace, the state of the page at the moment of
the failure. The agent can read and edit files, but not run commands. When it is done:

- The app shows the diff and re-runs the test to check the fix.
- Still failing? **Retry with output** sends the result back to the agent. You can also ask it for
  an adjustment in your own words.
- **Revert** undoes the agent's changes. It needs a git repo, and so does the diff. Files that
  already had uncommitted changes are left out of both, so commit or stash your work first.

It uses your own Claude Code account, and the panel shows what the session cost. A turn stops after
10 minutes. If the app can't find the `claude` command, point `KINORA_AGENT_CMD` at it.

## Open a local trace

Three ways, no account needed:

- **File → Open Trace…**
- **Drag-drop** a `.zip` onto the window.
- Pass a path as an argument, or open a `.zip` file with the app.

In the viewer's **Source** tab, **Open in editor** opens the selected frame with the same editor
command, as long as the file exists at the path the trace recorded (typically traces you recorded on
this machine).

Nothing to install? The [online viewer](https://kinora.dev/trace/) opens a `trace.zip` in your
browser, without uploading it. It also takes a zipped Playwright HTML report, such as one downloaded
from CI, and lists its traces.

## Signing in

The app signs in with the OAuth device flow: it shows a code, you approve it at
`app.kinora.dev/device` in your browser, and the app receives a token (stored in the OS keychain).

The account dashboard only works with kinora cloud: the app can't sign in to a self-hosted server.
Opening local traces needs no server, so it works for everyone.
