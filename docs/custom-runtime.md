# Writing a Custom Runtime

Most projects can use the built-in command runtime (`runtimeOptions.services` in `manifest.json`). Write a custom runtime only when local `--worktree` runs need orchestration that plain shell commands cannot cleanly express, such as shared build caches, version-manager routing, database cloning/teardown, or container stacks.

A custom runtime is a trusted local ESM module (`.mjs`) kept outside `proofs/`, typically in `<workspace>/.proofs-runtime/`.

## Runtime selection order

A manifest can never select runtime code. For `--worktree` runs, `proofs/run.mjs` resolves the runtime in this order:

1. `--runtime <path>` CLI flag
2. `PROOFS_RUNTIME` environment variable
3. `.proofs-runtime/runtime.mjs` beside the ticket's `.proofs/` directory
4. Built-in command runtime (`proofs/runtime/command.mjs`)

Run with `--plan` to confirm which runtime was selected (`Runtime: ...`) before starting a sandbox.

## ESM contract

Export `startSandbox` (required), plus optional `preflight` and `captureDataset` hooks:

```js
// .proofs-runtime/runtime.mjs (auto-discovered when named runtime.mjs;
// any other name such as my-runtime.mjs requires --runtime or PROOFS_RUNTIME)

const safe = (msg) => Object.assign(new Error(msg), { proofSafe: true });

/**
 * Optional. Called by `--check` before starting anything.
 * Return short strings naming what is missing or broken (names only, never values).
 * Any item in `problems` stops startup.
 */
export async function preflight({ workspace, commits, options, env, signal }) {
  const problems = [];
  const warnings = [];
  // Example: check required binaries, template files, or a running local DB container.
  return { problems, warnings };
}

/**
 * Optional. Called once per run before `startSandbox`.
 * Snapshot an approved synthetic dataset into `dir` and return a handle for `startSandbox`.
 */
export async function captureDataset({ dir, workspace, options, signal }) {
  return { snapshotPath: `${dir}/snapshot.sql` };
}

/**
 * Required. Start the pinned commits in `commits` using writable scratch space in `dir`.
 * Return `{ env, close }`.
 */
export async function startSandbox({ id, dir, workspace, commits, dataset, options, env, signal, redact }) {
  const started = [];

  async function close() {
    // Drain `started` so calling `close()` more than once is a no-op.
    for (const stop of started.splice(0).reverse()) {
      await stop();
    }
  }

  try {
    // 1. Export each pinned commit (committed HEAD only, never uncommitted working-tree edits):
    //    `commits` is keyed by app name: { [app]: { repo, sha } }.
    // 2. Allocate ephemeral loopback ports (127.0.0.1) and start services.
    // 3. Stream process output to `${dir}/service.log` (0o600) so diagnostics can retain it.
    // 4. Wait for readiness while honoring `signal` (AbortSignal).

    const port = 4100; // replace with an allocated free port
    return {
      env: {
        PROOF_APP_URL: `http://127.0.0.1:${port}`,
        // Optional:
        // PROOF_CONTEXT_TENANT: options.myProject?.tenant ?? 'demo',
        // PROOF_USERNAME: ...,
        // PROOF_PASSWORD: ...,
        // PROOF_API_HEADERS: JSON.stringify({ PROOF_APP_URL: { cookie: '...' } }),
        // NODE_EXTRA_CA_CERTS: `${dir}/ca.pem`,
      },
      close,
    };
  } catch (error) {
    // Roll back partial startup; preserve proofSafe on AggregateError if rollback also fails.
    try {
      await close();
    } catch (closeError) {
      const combined = new AggregateError(
        [error, closeError],
        error?.proofSafe ? error.message : 'Startup and rollback failed.',
      );
      if (error?.proofSafe) combined.proofSafe = true;
      throw combined;
    }
    throw error;
  }
}
```

## Return environment rules

The `env` object returned by `startSandbox` is validated by the harness before any adapter runs:

- **At least one `PROOF_<NAME>_URL` is required:** must be an HTTP(S) **origin** on loopback (`127.0.0.1`, `[::1]`, or `localhost` / `*.localhost`), with no path, query string, credentials, or fragment.
- **`PROOF_CONTEXT_<NAME>`:** optional context strings exposed to checks (for example a tenant slug). Resolved context from `runtimeOptions.context`, `profile.context`, and CLI `--context` is passed in `options.context` and also overlaid onto `sandbox.env` by `run.mjs` so CLI `--context` always takes precedence.
- **`PROOF_USERNAME` / `PROOF_PASSWORD`:** optional browser login credentials (scrubbed from reports and logs when `--redact` is set).
- **`PROOF_API_HEADERS`:** optional JSON string mapping URL variable names (such as `PROOF_APP_URL`) to `{ authorization }` or `{ cookie }` headers for Bruno folders declaring `"auth": "runtime"`.
- **`NODE_EXTRA_CA_CERTS`:** optional CA certificate path inside `dir` for private local HTTPS.

## Error redaction (`proofSafe`)

By default (`redact: false`), `run.mjs` surfaces full error messages so local debugging has full fidelity. When `--redact` (`redact: true`) is passed, `run.mjs` strips raw error messages so credentials, SQL, or response bodies cannot leak into `report.md`. Mark strictly safe failure messages (service name, step name, and exit code only, with zero command text, output, paths, or secrets) so `--redact` runs remain actionable:

```js
throw Object.assign(new Error('api: build failed (exited with code 1)'), { proofSafe: true });
```

Write detailed build and server logs to `${dir}/service.log` (`0o600`). `run.mjs` copies non-empty `service.log` into `<run-dir>/diagnostics/service.log` on all runs by default, and on any failure, `--check` error, or `--debug` run under `--redact`.

## Isolation and cleanup checklist

- **Committed HEAD only:** export `commits[app].sha` (for example with `git archive`) instead of running directly inside the user's checkout.
- **Unique per-run resources:** derive scratch database names, cookie prefixes, and lock files from `id` so concurrent runs (such as base vs. feature) never collide.
- **Honor `signal`:** abort long-running builds, readiness waits, and child processes when `signal.aborted` fires.
- **Idempotent `close()`:** `run.mjs` calls `close()` even after failures or cancellation. Always tear down child processes and drop scratch databases you created.
- **Keep `proofs/` agnostic:** never import your custom runtime from `proofs/` or reference project-specific paths inside `proofs/`.
