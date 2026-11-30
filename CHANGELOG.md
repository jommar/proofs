# Changelog

All notable changes to `proofs` are documented in this file.

## 2026-11-30

### Added
- **Per-AC browser screenshots:** `proof.screenshot(locator, { mask })` in `bdd/fixtures.mjs` saves the element an AC is about (masked locators blacked out); a test that takes none keeps the final viewport of the page it used, after waiting up to 5 seconds for its network to go idle so a reload is not captured mid-load. Screenshots always start in the adapter's private diagnostics.
- **`publicScreenshots` target profile field:** maps context keys (or `"source"`) to patterns; when all match, `run.mjs` moves the run's screenshots to `<run-dir>/screenshots/` and `report.md` links them. Otherwise they are kept in `diagnostics/screenshots/`, even on a passing `--redact` run, and the report only counts them.
- **Run output layout** documented in `README.md` ("Run output").

## 2026-11-23

### Changed
- **Unredacted output by default with `--redact` / `PROOF_REDACT=1` counterpart:** `run.mjs` and `dashboard.mjs` now emit full unredacted reports, `--plan`/`--check` output, `ledger.json` (mode `0o600`), `runs.json`, `dashboard.html` (with embedded text `diagnostics/`), error messages, and adapter NDJSON by default for local debugging. Pass `--redact` (propagated as `PROOF_REDACT=1` to adapters) to restore the strict redacted, secret-free counterpart (`proofSafe`-only errors, `[redacted]` scrubbing, masked commands, `0o644` secret-free `ledger.json`, and no embedded diagnostics in `dashboard.html`). Tracked `.proofs/targets.json` profile validation remains strictly secret-free.
- **`--summary` persona and multi-commit accuracy:** `--summary` now distinguishes an AC whose required persona was never run (`Not run (<persona>)` plus a warning) from genuine `N/A` (missing capability or writes denied). When `ledger.json` holds more than two local commit sets, `--summary` compares the oldest ancestor to the newest commit set and warns about omitted sets.

### Added
- **Offline static check validation in `--plan` and `--check`:** Extracted `bdd/tags.mjs` and `api/validate.mjs` so `--plan` and `--check` validate BDD specs (unknown `@AC` tags, multiple distinct `@AC` tags on one test), API `proof.json`/`.bru` files (schema, parsing, unique `meta.seq`, AC IDs, and `auth: "runtime"` in `--url` mode without `PROOF_API_HEADERS`), and warn on uncovered applicable ACs before starting a sandbox.
- **Richer API failure diagnostics and `--debug` pass logging:** `api/bruno.mjs` exports `evaluateAssertion` and `api/run.mjs` logs assertion `name`, `operator`, `expected`, and `actual` values, `bodyStatus`/`bodyShape` mismatches, and prerequisite capture failures to `diagnostics/api/api.log`. With `--debug` (`PROOF_DEBUG=1`), `api.log` also records HTTP status, content-type, headers (filtering sensitive headers under `PROOF_REDACT=1`), and a response body snippet on passing requests.
- **`--before <sha>` and `--after <sha>` for `--summary`:** Explicitly select which local commit sets to compare in `--summary`.
- **`--context key=value` in `--worktree` mode:** Supported alongside `--url` with 3-way precedence (`runtimeOptions.context` < `profile.context` defaults < CLI `--context`), reaching adapters as `PROOF_CONTEXT_<KEY>` (including custom runtimes) and recorded in `--plan`, `report.md`, `runs.json`, and `ledger.json`.

## 2026-11-21

### Changed
- **Plain Playwright specs in `bdd/`:** Replaced `playwright-bdd`, `@cucumber/gherkin`, and `@cucumber/messages` (36 packages removed) with direct `@playwright/test` execution (`*.spec.{mjs,js,ts}`).
- **`bdd/fixtures.mjs`:** Exports `{ test, expect }` directly from `@playwright/test` (extended with `_localNavigation` and `proof`), removing `createBdd` and `Given`/`When`/`Then`.
- **`bdd/run.mjs`:** Discovers static `@AC<N>` tags directly from Playwright spec files (`{ tag: '@AC1' }` or inline test titles), filters `--ac` runs via Playwright `grep`, and invokes `playwright test` directly without `bddgen`.
- **Examples and docs:** Converted `examples/acme-1/bdd/` to `inventory.spec.mjs` and updated `bdd/README.md`, `README.md`, `SKILL.md`, and self-tests.

### Added
- Dashboard Base/Feature compare view, branch display, and layout improvements (`b0d0d34`).
- Clearer build lookup reporting when a target profile names no `version` endpoint (`af68690`).
- Live stderr progress announcements: run ID, PID, phases, and per-AC results (`f3cb2f5`).
- `--summary` run labeling by date and short ID, with cross-session UTC date gap notes (`e0677c4`).
- `--help` output with grouped flags, examples, and discovered workspace tickets (`5bef6c9`).
- Sibling proof folder notices for multi-app tickets (`b6a420f`).
- Adapter list included in `Proof inputs digest` output (`312c043`).
- Automatic skipping of empty adapter folders with a warning (`5000cb5`).
- Live run progress tracking and auto-refresh in `dashboard.html` (`e80047b`).
- Masked run command display in `dashboard.html` and `ledger.json` (`cbe5bd8`).
- Target profiles (`targets.json`), capability/write/persona filtering, named data sources, qualification probes, build detection, and durable `ledger.json` with `--summary` (`459c4fd`).

## 2026-11-20

### Added
- Self-contained offline HTML dashboard (`dashboard.mjs`), GitHub Actions CI workflow, additional Bruno API operators, and runtime reliability fixes (`98538f5`).
- `--ac`, `--debug`, `--serve`, private `0o600` diagnostics, `runs.json` index, and `prune.mjs` (`8be7b6a`).
