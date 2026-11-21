# Debugging and Fast Iteration

Use this workflow to separate environment problems from real AC failures and iterate on checks without restarting local services on every edit.

## Recommended loop

1. **Offline check (`--plan`):**
   ```bash
   node proofs/run.mjs TEAM-42 --target local --worktree app=.worktrees/app-feature --plan
   ```
   Starts nothing and writes no files. Lists every `Problem:` and `Warning:` in one pass (missing login env vars, required `null` profile fields, source qualification, dirty checkouts, missing `link` targets, and which runtime is selected). Fix every `Problem:` before running.

2. **Readiness check (`--check`):**
   ```bash
   node proofs/run.mjs TEAM-42 --target local --worktree app=.worktrees/app-feature --check
   ```
   Runs offline preflight, the runtime's `preflight()` hook (if present), and starts the sandbox (or probes `--url` origins) without running any adapters. Prints `ready`, `ready with warnings`, or `NOT READY` with causes.
   - HTTP `401` or `403` on `--url` means the origin is reachable but unauthenticated (`--check` does not log in).

3. **Fast edit loop (`--serve` + `--ac` + `--debug`):**
   For local `--worktree` runs, keep the sandbox running in one terminal:
   ```bash
   node proofs/run.mjs TEAM-42 --target local --worktree app=.worktrees/app-feature --serve
   ```
   Copy the printed `--url` command (keeping `--target local` so local `writes` and capabilities stay enabled) into a second terminal and iterate on one AC at a time:
   ```bash
   node proofs/run.mjs TEAM-42 --target local --url app=http://127.0.0.1:<port> --ac AC1 --debug
   ```
   Stop the `--serve` terminal with `Ctrl-C` when done; the sandbox tears down cleanly.

4. **Full run (no `--ac`, no `--debug`):**
   Run the full ticket without `--ac` or `--debug` so the result is recorded in `.proofs/<ID>/ledger.json` and included in `--summary`.

## Using dev tools to go faster

Local dev tools are allowed during testing and authoring so setup and iteration stay fast:

- **Faster startup and iteration:** use dev servers, SHA-keyed build caches, or `--serve` instead of rebuilding from scratch on every edit.
- **Faster test setup:** use fixture/seeding scripts, test-support routes, or `page.route(...)` to stub unrelated third-party requests rather than clicking through unrelated prerequisite screens.
- **Faster diagnosis:** use browser DevTools, Playwright's trace viewer on `diagnostics/bdd/playwright/`, and `--ac` + `--debug` to inspect failures directly.

Keep one boundary: dev tools may speed up setup, startup, and inspection, but must never mock out or bypass the actual behavior claimed by the AC.

## Reading private diagnostics

`report.md` is intentionally redacted (only typed facts, static reason codes, and `proofSafe` startup messages). Raw failure details live in `<run-dir>/diagnostics/` (`0o600` permissions, inside `.proofs-out/<ID>/<run-id>/diagnostics/`):

| File | What it contains |
| --- | --- |
| `service.log` | Combined stdout/stderr from local sandbox setup and running services. |
| `bdd/playwright.log` | Raw Playwright runner output for the `bdd` adapter. |
| `bdd/bdd-failures.json` | Detailed Playwright assertion failures and stack traces. |
| `bdd/stdio.log` | Raw stdout/stderr from the `bdd` adapter process. |
| `bdd/playwright/` | Playwright failure traces and screenshots (captured on browser failure **only when `--debug` is set**). |
| `api/api.log` | Raw Bruno execution log for the `api` adapter. |
| `api/stdio.log` | Raw stdout/stderr from the `api` adapter process. |

Diagnostics are retained automatically on any failing or blocked run (including a failed `--check`), and on passing runs when `--debug` is passed. Playwright traces and screenshots require `--debug`.

## Understanding AC statuses

| Status | Meaning | Affects exit code? |
| --- | --- | --- |
| `Pass` | Check ran and confirmed the AC. | No (0) |
| `Fail` | Check ran and contradicted the AC. | Yes (nonzero) |
| `Blocked` | Prerequisite, login, fixture, or startup failed (not a product verdict). | Yes (nonzero) |
| `Uncovered` | No adapter check tagged this AC (or its adapter folder was empty/excluded via `--only`). | Yes (nonzero) |
| `Skipped` | Excluded by `--ac` filter (partial run). | No |
| `Not applicable here` | Skipped because the target lacks a required capability, denies `writes`, or uses a different `persona`. | No |

## Common issues

- **Digest mismatch in `--summary`:** `Proof inputs digest` hashes the check files, `manifest.json` ACs, CSVs, and the active adapters (`--only` changes it). If you edit a check between a base run and a feature run, rerun both so the digests match.
- **Uncommitted changes not showing up in `--worktree`:** Local runs export committed `HEAD` only (`git archive`). Commit your changes in the worktree (or use `--url` against a dev server) before rerunning.
- **Run stuck as `interrupted` on `.proofs-out/dashboard.html`:** The runner process was killed or stopped sending heartbeats for over a minute. No manual cleanup is needed; the next run updates `runs.json` and rebuilds the dashboard automatically, and stale `.runs.lock` directories are recovered automatically.
- **Cleaning up old `.proofs-out/` folders:** `runs.json` drops index entries older than 30 days, and `prune.mjs` removes any unindexed run folder older than 24 hours. Preview with `node proofs/prune.mjs --out .proofs-out` (omit `--out` only if your `.proofs-out/` lives inside `proofs/`) and delete with `--yes`. `.proofs/<ID>/ledger.json` is never pruned.
