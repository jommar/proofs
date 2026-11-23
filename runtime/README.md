# Built-in command runtime (`runtime/command.mjs`)

Default local runtime used by `run.mjs` whenever `--worktree` is passed and no `--runtime`, `PROOFS_RUNTIME`, or `.proofs-runtime/runtime.mjs` is selected.

## What `startSandbox` does

For each service declared in `manifest.json` under `runtimeOptions.services` (in declaration order):

1. Streams `git -C <repo> archive --format=tar <sha> | tar -x -C <dir>/src/<app>` (committed `HEAD` only; no intermediate `.tar` file).
2. Symlinks every relative path listed in `service.link` (e.g. `node_modules`) from the checkout into the exported tree.
3. Allocates a free loopback port (`127.0.0.1:<port>`), runs each `service.setup` command sequentially, then spawns `service.start` in its own process group.
4. Polls `service.ready` (default `/`, timeout `readySeconds`, default `120`) until HTTP status `< 500`.

All stdout/stderr goes to `<dir>/service.log` (`0o600`). By default (unredacted), `run.mjs` copies non-empty `service.log` to `<run-dir>/diagnostics/service.log` on all runs, and setup/start/readiness errors include the expanded command, recent output snippet, spawn/fetch error, and full readiness URL. When `--redact` (`redact: true`) is passed, `service.log` is copied only on failure or `--debug`, and errors report only `proofSafe` messages (service, step, exit code, and path-only readiness timeout) so `report.md` stays redacted.

## Teardown & rollback contract

- `close()` sends `SIGTERM` to all started service process groups in parallel, waits up to 5 seconds (abortable once all exit), sends `SIGKILL` to any survivors, runs `runtimeOptions.teardown` commands, and flushes `service.log`.
- If startup fails partway, `startSandbox` runs `close()` to roll back. If rollback also fails, it throws an `AggregateError` (preserving `proofSafe` from the startup error, or full details when `!redact`) so `run.mjs` retains `.private/run/sandbox` for inspection.

## Writing a custom runtime

Custom runtimes (passed via `--runtime <path>`, `PROOFS_RUNTIME`, or `.proofs-runtime/runtime.mjs`) implement the same ESM contract:

- `export async function startSandbox({ id, dir, workspace, commits, dataset, options, env, signal, redact })` → returns `{ env, close }`.
- `export async function captureDataset({ dir, workspace, options, signal })` *(optional)* → returns a dataset handle passed to `startSandbox`.
- `export async function preflight({ workspace, commits, options, env, signal })` *(optional)* → returns `{ problems, warnings }` (arrays of short strings with names only, never values when `--redact` is set). `--check` calls it before starting anything and lists its findings with the harness's own; a problem stops the sandbox from starting. The built-in runtime exports one too (missing `passEnv` variables are warnings, missing `link` targets problems), which also runs at `--plan`.
- Write process logs to `join(dir, 'service.log')` (`0o600`) so `run.mjs` automatically preserves them under `diagnostics/` (on all runs by default, or on non-pass/`--debug` runs under `--redact`).
- Mark user-safe failure messages with `Object.assign(new Error(msg), { proofSafe: true })` (service/step/exit code only — never secrets, command text, or tenant data) so `--redact` runs still surface actionable startup causes.

Verify changes with:

```bash
node --test test/command-runtime.test.mjs
```
