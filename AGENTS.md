# AGENTS.md — Contributing to `proofs`

This file governs **modifying the `proofs` harness itself**. For *running* or *writing* ticket proofs, read [`README.md`](README.md) and [`SKILL.md`](SKILL.md) instead.

## Non-negotiable invariants

1. **Stay strictly project-agnostic.** `proofs` is a standalone public repo. Never add product names, app-specific build commands, NVM paths, Docker assumptions, or workspace-specific paths here. Project-specific runtimes and helpers belong in a consumer's own `.proofs-runtime/` or `.proofs/_shared/`, outside this repo.
2. **Preserve the unredacted default and `--redact` boundary.** By default (`redact: false`), `report.md`, adapter NDJSON, errors, and `dashboard.html` run unredacted for local debugging. When `--redact` (propagated as `PROOF_REDACT=1` to adapters) is set, `report.md` and adapter NDJSON rows may contain only typed facts, static reason codes, and explicitly marked `proofSafe` startup messages — never credentials, raw command text, response bodies, stack traces, or tenant/customer data — and raw logs, `bdd-failures.json`, `api.log`, and `--debug` Playwright artifacts belong **only** under private `0o600` `<run-dir>/diagnostics/` (never embedded in `dashboard.html`).
3. **Preserve clean-room isolation.** Local `--worktree` runs always export committed `HEAD` only (never mutate checkouts or test uncommitted edits). Adapter inputs are staged read-only and hashed into `Proof inputs digest`.
4. **Keep profiles secret-free, and protect unredacted ledger/preflight output.** Target profiles (`.proofs/targets.json`) always hold origins, identifiers, and variable names only (literal passwords remain forbidden). By default `ledger.json` records full unredacted run details at file mode `0o600` (remaining `0o600` whenever any entry has `redacted: false`), and `--plan`/`--check`/`--summary` run unredacted. Under `--redact`, `ledger.json` (`0o644` when all entries are redacted) and every `--plan`/`--check`/`--summary` line hold statuses, names, the masked command line (paths, `--context` values and URL credentials replaced), and parsed host/port/database only — never a credential, connection string, observed text, or row value.
5. **Keep tests self-contained.** Never depend on `.proofs/` or `.proofs-out/` in harness tests; put tests in `test/`, `api/run.test.mjs`, and `bdd/selftest.mjs`.

## Where to read before editing

- CLI, orchestration, diagnostics, `--serve`: `run.mjs`, `lib/`
- Built-in local runtime (`command.mjs`): [`runtime/README.md`](runtime/README.md)
- Browser Playwright adapter (`run.mjs`, `tags.mjs`, `fixtures.mjs`, `reporter.mjs`): [`bdd/README.md`](bdd/README.md)
- Declarative Bruno HTTP adapter (`run.mjs`, `validate.mjs`, `bruno.mjs`, `local-http.mjs`): [`api/README.md`](api/README.md)

## Verify before finishing

Run both commands from the `proofs/` directory (Node.js 22+):

```bash
node --test test/*.test.mjs api/run.test.mjs bdd/selftest.mjs
node examples/built-in-demo.mjs
```
