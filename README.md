# Proofs

Check a finished change against its acceptance criteria (ACs). A run executes a ticket's checks against **one target**, exactly one of:

- **A local checkout:** `--worktree <dir>` starts the app from that Git checkout (the base or the feature branch) and runs the checks against it. Run it once per branch and compare the two reports.
- **A running environment:** `--url <origin>` runs the checks against a URL you name (local, dev, UAT, or any live site). Nothing is started.

A tracked [target profile](#target-profiles) (`--target <name>`) names each environment once, so the same ticket runs the same way in separate sessions for local, dev, UAT and live, and `--summary` merges them into one table.

Use [Playwright](bdd/README.md) for what a user sees and [Bruno](api/README.md) for HTTP. No ticket tracker, database or container engine is required.

## Try the example

Linux, Node.js 22+ and Git:

```bash
npm --prefix api ci
npm --prefix bdd ci
npm --prefix bdd exec -- playwright install chromium
node examples/built-in-demo.mjs
```

It builds a tiny inventory app with a base commit and a feature commit as two Git worktrees, then runs the same real browser and API checks against the base (both ACs fail), the feature (both pass) and the feature build served on this machine's network address (`--url`, pass). No Docker, database or login.

Setting up a fresh workspace or machine for the first time? Follow [`docs/workspace-setup.md`](docs/workspace-setup.md) to configure `.gitignore`, choose one `.proofs/` home, and optionally scaffold `.proofs/targets.json`.

## Run a ticket

```bash
node proofs/run.mjs TEAM-42 --worktree ~/work/app-feature --login APP_USER,APP_PASS   # one local checkout
node proofs/run.mjs TEAM-42 --worktree ~/work/app-base    --login APP_USER,APP_PASS   # the base, to compare
node proofs/run.mjs TEAM-42 --url https://dev.example.com --branch feature/x         # a running environment
node proofs/run.mjs TEAM-42 --worktree ~/work/app-feature --plan    # resolve inputs, digest and runtime; starts nothing
node proofs/run.mjs TEAM-42 --worktree ~/work/app-feature --check   # start (or probe) only; run no ACs
node proofs/run.mjs TEAM-42 --worktree ~/work/app-feature --serve   # keep the local sandbox up and print --url iterate command
node proofs/run.mjs TEAM-42 --url http://127.0.0.1:4100 --ac AC1 --debug  # iterate on one AC with private failure diagnostics
node proofs/run.mjs TEAM-42 --target dev --plan                     # a profile supplies urls, context, logins and capabilities
node proofs/run.mjs TEAM-42 --target dev --persona driver           # one persona per run
node proofs/run.mjs TEAM-42 --target dev --redact                   # redact credentials, values, paths and diagnostics for sharing
node proofs/run.mjs TEAM-42 --summary                               # AC x target matrix and a ticket comment from every recorded run
node proofs/run.mjs TEAM-42 --summary --before <sha> --after <sha>  # pick specific local commit sets for Before and After
node proofs/run.mjs --help                                          # flags by purpose, examples, and the tickets in .proofs/
```

`--help` (or `-h`) prints the flags grouped by what to run, where, which user and data, and diagnostics, example commands, and then the ticket folders found in `<workspace>/.proofs/` and the harness's own `.proofs/`, each with the `--worktree <app>=<dir>` names its manifest's `runtimeOptions.services` expect (read as JSON; nothing is executed and no environment value is shown). It exits 0; bad arguments print the usage line and exit 1.

One ticket may have several check folders, for example one per app (`TEAM-42` and `TEAM-42-web`). Running `TEAM-42` covers only its own folder, so any run of it (including `--plan`, `--check` and `--summary`) prints `Note: sibling proof folder(s) for the same ticket: TEAM-42-web. Run each ID separately.` The note is informational and does not change the exit code.

A run without `--url`, `--worktree`, or a `--target <profile>` with `urls` fails with `Give a target`. Add `--workspace <path>` if you are not in the directory the paths are relative to. Read `.proofs-out/TEAM-42/<run-id>/report.md`: one row per AC with a single Result column.

| Result | Meaning |
| --- | --- |
| Pass | The check exercised the claimed behavior and it held. |
| Fail | The check exercised the claimed behavior and contradicted it. |
| Blocked | A fixture, login, response or evidence was missing. This is not a product failure. |
| Uncovered | No adapter check tagged this AC (or its adapter folder was empty or excluded by `--only`). |
| Skipped | Excluded by `--ac` filter (partial run). |
| Not applicable here | The manifest says this AC cannot run on this target: a capability it lacks, writes it denies, or another persona (see [Capabilities, writes and personas](#capabilities-writes-and-personas)). |

The command exits nonzero for any blocker, uncovered AC or nonpassing result; Skipped and Not applicable here are ignored. A pass on the base is a valid result; don't manufacture a regression.

**Is the environment broken, or did the AC fail?** `--plan` and `--check` both collect every problem they can find in one pass instead of stopping at the first, and list them as `Problem:` and `Warning:` lines (a problem makes the exit code nonzero):

- `--plan` (offline, starts nothing): login variables set, target profile fields still required (including required `null` `context` keys in both `--url` and `--worktree` modes), source password variable set, the chosen source qualifying for the ticket's fixtures (see [Data sources](#data-sources)), dirty or untracked checkouts (a warning, or a problem with `--require-clean`), `--expect-commit` contained in the checkout, static validation of `bdd/` specs (unknown `@AC` tags, multiple distinct `@AC` tags on one test) and `api/` checks (`proof.json` schema, `.bru` parsing, unique `meta.seq`, AC ID membership, and `auth: "runtime"` in `--url` mode with `PROOF_API_HEADERS` unset), warnings for applicable ACs with no covering check, and, for the built-in runtime, `passEnv` variables (warning) and `link` targets (problem).
- `--check` runs the same checks, then the runtime's own `preflight()` hook if it has one (see [Write a custom runtime](#write-a-custom-runtime)), then starts the checkout (or, with `--url`, probes each origin), and prints `ready`, `ready with warnings` or `NOT READY — <causes>`. With problems found before startup, a local sandbox is not started. An origin that answers HTTP 401 or 403 is reported as reachable but unauthenticated: `--check` does not log in, so the login itself is not verified.

By default, startup and adapter failures include full diagnostic details (expanded commands, output snippets, error messages, and actual-versus-expected assertions) so local debugging has full fidelity. Passing `--redact` restores the strict redacted counterpart: startup failures show only `proofSafe` service, step and exit code (for example `app: setup command 2 failed (exited with code 3)`), secrets are scrubbed, and command text/output stay out of `report.md`. Local runs do not need the commit pushed: the harness exports the checkout's committed `HEAD`. Problems that make a run meaningless (a required profile field, `--require-clean`, a source password that cannot be resolved, `--expect-commit` on the wrong checkout) also stop a real run before anything starts.

`--only bdd` or `--only api` (repeatable) runs just those adapters; the other ACs report as uncovered. Use it to keep a read-only run away from checks that write.

An adapter folder (`bdd/` or `api/`) that holds no check files is treated as absent: the adapter is not run, `--plan` and `--check` print a `Warning:` naming the folder, and the report's Execution notes say it was skipped. ACs that only it would cover report Uncovered, never Pass.

`--ac AC1,AC3` (repeatable) runs only the listed ACs and marks unselected ACs as skipped (partial run). Combine with `--serve` (which keeps a local `--worktree` sandbox running until `Ctrl-C` and prints the matching `--url` iterate command) to debug checks without restarting services each time.

`--debug` enables Playwright failure traces/screenshots under `diagnostics/bdd/playwright/` and logs passing HTTP requests (status, content-type, headers and response body snippet) into `diagnostics/api/api.log`; under `--redact`, it also keeps private `0o600` diagnostics on passing runs. By default (unredacted), any run retains non-empty log diagnostics under `<run-dir>/diagnostics/` (`service.log`, `bdd/playwright.log`, `bdd/bdd-failures.json`, `bdd/stdio.log`, `api/api.log`, `api/stdio.log`) and `.proofs-out/dashboard.html` embeds text diagnostic files; passing `--redact` (propagated as `PROOF_REDACT=1` to adapters) retains diagnostics only on failure or `--debug`, keeps `report.md` strictly redacted, and omits diagnostics from `dashboard.html`. Each report and `runs.json` entry records total and per-phase durations (`startup`, adapters, `teardown`). See [`docs/debugging.md`](docs/debugging.md) for the full `--plan` -> `--check` -> `--serve` troubleshooting loop.

While a run is in progress, `runs.json` holds a `running` entry for it (start time, settings, current phase, the runner's pid and a heartbeat updated every 15 seconds) and `.proofs-out/dashboard.html` is rebuilt at each phase (`setup`, `startup`, then each adapter, `teardown`), so the page shows the run, its phase and elapsed time and reloads itself every 5 seconds while anything is running. The entry becomes the normal record when the run ends. A running entry whose process is gone or whose heartbeat is over a minute old shows as `interrupted`. Progress is phase-level, not per AC, and a failed progress write is only a warning. `--check` and `--serve` show no progress, and the ledger only ever gets finished runs.

The console follows the same phases. A run prints `Run <run-id> started (pid <pid>)` on stderr at once, then `Phase: <name>` as each phase starts, and at the end one `<AC id> <Result>` line per AC (`Pass`, `Fail`, `Blocked`, `Uncovered`, `Skipped` or `Not applicable here`) before the `Report: <path>` line on stdout. These lines hold only ids, the pid, phase names and result words; `--plan`, `--check`, `--summary`, `--help` and `--serve` print none of them.

## Test a local checkout

`--worktree [app=]<dir>` tests one checkout. The directory must be a Git checkout root; its committed `HEAD` is exported and started with the manifest's `runtimeOptions.services` recipe (see [Built-in runtime](#built-in-runtime)). The report lists each checkout's commit and whether it was clean; uncommitted changes are not tested. Leave the app name off when the manifest has one app; otherwise name each one (`--worktree web=<dir> --worktree api=<dir>`).

`--login <userVar>,<passVar>` names the two environment variables that hold the username and password (never the values). It overrides the manifest's `login` and works with both `--worktree` and `--url`.

`--context key=value` (repeatable) also works in `--worktree` mode, merging lowest-to-highest: `manifest.runtimeOptions.context` < `profile.context` (non-null defaults) < CLI `--context`. Resolved values reach adapters as `PROOF_CONTEXT_<KEY>` (overlaid onto custom runtime `sandbox.env` too) and are recorded in `--plan`, `report.md`, `runs.json`, and `ledger.json`.

The runtime is chosen in this order: `--runtime <path>`, `PROOFS_RUNTIME`, `.proofs-runtime/runtime.mjs`, then the built-in runtime. `--plan` prints which one.

## Test a running environment

Pass `--url` and the harness starts nothing and needs no runtime or Docker. It runs the checks against the origins you give and reports one result per AC.

```bash
node proofs/run.mjs TEAM-42 --url https://dev.example.com
node proofs/run.mjs TEAM-42 --url web=https://dev.example.com --url api=https://api.dev.example.com \
  --context tenant=acme --branch feature/x
```

- `--url [name=]<origin>` is repeatable. An origin is `http(s)://host[:port]`, with no path, query or credentials. A bare origin is named `app` and reaches the checks as `PROOF_APP_URL`; `web=...` becomes `PROOF_WEB_URL`. Checks reference these names, so a ticket's checks work against any environment.
- `--context key=value` becomes `PROOF_CONTEXT_<KEY>` (for example a tenant or client slug).
- `--branch <name>` is a label printed in the report for the branch the environment is expected to serve. It is not verified; the harness cannot see what a remote environment deployed.
- **Logins** are never values in a flag or manifest. Either set `PROOF_USERNAME` and `PROOF_PASSWORD` (browser checks), or use `--login` or a top-level `"login": { "usernameEnv": "APP_DEV_USER", "passwordEnv": "APP_DEV_PASS" }` in the manifest to name the variables that hold them. For API folders with `"auth": "runtime"`, set `PROOF_API_HEADERS` (a JSON map from URL name to `authorization` or `cookie` headers).
- The variables come from your environment, then from `<workspace>/.env`. The file is plain `KEY=VALUE` lines (quotes allowed, no expansion) and the real environment wins. Only the variables the harness looks up are used. Pass `--redact` when you need credentials and sensitive values withheld from reports, ledgers, and output.
- TLS is verified. For a private CA set `NODE_EXTRA_CA_CERTS=<absolute path>`. `--insecure-tls` skips certificate checks (for example a local mkcert setup); use it only on environments you control.
- The adapters can reach only the origins you listed. **Checks that create or change data change that environment**, so mark them `"writes": true` (a profile then has to allow writes) and never aim a write check at production.
- The report says no revision was pinned: it describes what the environment served during the run.

## Target profiles

A tracked, secret-free `.proofs/targets.json` file names each environment once so `--target <name>` supplies origins (`urls`), non-secret `context` (both `--url` and `--worktree` modes), `insecureTls` (`--url` mode only), `login` and `personas` variable names, `capabilities` (including `writes`), local data `sources`, an optional `version` endpoint for `--expect-commit <sha>`, and an optional `publicScreenshots` rule (which runs may keep screenshots beside the report). Unknown fields are rejected so a secret cannot slip in, and explicit CLI flags override profile values. See [`docs/targets-and-sources.md`](docs/targets-and-sources.md) for the full schema, multi-environment example, and rules.

## Capabilities, writes and personas

An AC in `manifest.json` can declare `requires` (capability names), `writes: true`, and `persona: "<name>"`. When a target lacks a capability, denies `writes`, or runs a different persona, the harness skips that AC before invoking adapters and records `Not applicable here` (ignored by the exit code). This guard is declarative: declare `writes: true` on every mutating check. See [`docs/targets-and-sources.md`](docs/targets-and-sources.md#personas-capabilities-and-writes) for details.

## Data sources

For local `--worktree` runs, a profile can define named read-only `sources` (`passwordEnv` or `passwordCommand`). The harness never connects to a database itself; it resolves the chosen source (`--source <name>`, then raw `sourceEnv`, then `defaultSource`) into `sourceEnv` (default `PROOF_SOURCE_URL`) for your setup script or runtime to dump into a disposable scratch DB. Tickets may also declare `sourceRequires` (a read-only probe and/or `known` verdicts) so `--plan` and `--check` report which sources qualify before startup. See [`docs/targets-and-sources.md`](docs/targets-and-sources.md#data-sources-and-qualification-probes) for the probe contract and example.

## Report inputs

Each report has an `## Inputs` section recording the target profile and its file, the persona, context values (for example the tenant, in both `--url` and `--worktree` modes), login variables, the source, capabilities, the detected build, and `recordEnv` values. By default (unredacted), `## Inputs` includes resolved login credentials, full source URLs, and all set `recordEnv` values for local debugging. When `--redact` is passed, `## Inputs` holds non-secret inputs only (login variable names and set/unset state, parsed source host/port/database, `recordEnv` values matching a credential or URL credential characters shown as `withheld`), and every known secret is scrubbed from the entire report.

## Summarize a ticket across targets

Every complete run is also appended to `.proofs/<ID>/ledger.json`, beside the ticket's inputs. Unlike `.proofs-out/runs.json` it is never pruned. By default `ledger.json` records full unredacted run details (unmasked commands, context, worktree paths, login/source/recorded values, observed text, and issues) at file mode `0o600` (and stays `0o600` as long as any entry has `redacted: false`). Pass `--redact` on runs when you want a secret-free `ledger.json` (`0o644` when all entries are redacted, with masked commands and no observed text or secrets) that is safe to track in Git. `node proofs/run.mjs <ID> --summary` reads it and prints an AC x target matrix plus a ticket comment in Markdown:

- Only complete runs count; `--ac` and `--debug` runs are left out.
- Per target it takes the latest run per persona and, per AC, the latest of those where the AC applied. If an AC's required persona was never run on that target (and the AC is not blocked by a missing capability or denied writes), the cell renders `Not run (<persona>)` with a warning rather than collapsing into `N/A`.
- Local runs on different commits become **Before** and **After** (with a Verdict column) when Git shows one commit is an ancestor of the other. If the ledger holds more than two local commit sets, `--summary` compares the oldest ancestor to the newest commit set and warns about omitted sets; pass `--before <sha>` and/or `--after <sha>` to select specific commit sets explicitly. Each column line names its runs by date and short run id (`run 2026-11-20 0ac19f01`), and a line says so when the Before and After runs were started on different UTC dates.
- Each profile without a complete run gets a `Not verified on <target>.` line, and a different proof inputs digest across runs is flagged.

## Write a ticket's proofs

```text
.proofs/TEAM-42/       # in your workspace (or proofs/.proofs/TEAM-42/)
  manifest.json
  bdd/        # optional: Playwright *.spec.{mjs,js,ts} files
  api/        # optional: proof.json and .bru files
  fixtures/   # optional: approved synthetic CSVs
```

Keep ticket folders in `<workspace>/.proofs/TEAM-42/` (recommended when tracking profiles or checks in your workspace) or in `proofs/.proofs/TEAM-42/` (gitignored inside this repo). Reports go to `.proofs-out/` beside whichever `.proofs/` root holds the ticket. If a ticket folder exists in both places, `proofs/.proofs/` wins, so pick one home (see [`docs/workspace-setup.md`](docs/workspace-setup.md) for `.gitignore` options). Give each AC a stable ID and write it from the issue or agreed spec, not from the diff or the author's results.

```json
{
  "acs": [{ "id": "AC1", "claim": "The confirmation shows the saved item name." }],
  "login": { "usernameEnv": "APP_USER", "passwordEnv": "APP_PASS" },
  "runtimeOptions": { "services": { "app": { "app": "catalog", "start": "node server.js" } } },
  "csv": ["fixtures/items.csv"]
}
```

- **`acs`:** required. The only other fields are optional.
- **`login`:** the names of the environment variables that hold the login (see above).
- **`runtimeOptions`:** non-secret settings for the runtime, used by `--worktree`. The built-in runtime reads its services from here. Not used with `--url`.
- **`csv`:** regular CSV files inside the ticket directory with distinct names. Staged read-only.
- **Per AC `requires`, `writes`, `persona`:** see [Capabilities, writes and personas](#capabilities-writes-and-personas).
- **`recordEnv`:** variable names whose values the report may print (see [Report inputs](#report-inputs)).
- **`sourceRequires`:** what the fixtures need from a data source (see [Data sources](#data-sources)).
- Never put credentials or customer data in a manifest, check or CSV.

## Built-in runtime

For most projects nothing needs writing: list the services in the manifest and `--worktree` starts each one from the checkout's committed `HEAD` as a local process (`examples/built-in-demo.mjs` runs this end to end):

```json
"runtimeOptions": {
  "services": {
    "app": {
      "app": "catalog",
      "setup": ["npm ci"],
      "start": "node server.js",
      "ready": "/health"
    }
  },
  "passEnv": ["DB_PASSWORD"],
  "context": { "tenant": "demo" },
  "teardown": []
}
```

For each service in order, it:

1. exports the checkout's commit with `git archive` into the run's directory (committed files only);
2. symlinks each `link` path (for example `node_modules`) from the repository checkout;
3. runs the `setup` commands, then `start`, with `PORT` (a free loopback port), `HOST` and your `env` entries;
4. polls `ready` (default `/`, up to `readySeconds`, default 120) until the server answers below HTTP 500.

It returns `PROOF_<SERVICE>_URL` for each service, so name a service `app` to get `PROOF_APP_URL`. On close it stops every process and runs `teardown`.

- `app` names the `--worktree` app whose commit the service runs (default: the service name). Several services can run the same app.
- Placeholders in `setup`, `start`, `env` and `teardown`: `{port}`, `{dir}` (the run's directory), `{src}` (the exported tree), `{id}`, `{slug}` (the id as a safe identifier, unique per run; use it for scratch database names), `{workspace}` (the workspace directory, so a manifest needs no machine-specific absolute paths) and `{url:<service>}` (an earlier service's URL).
- Services get only `PATH`, `HOME`, `LANG`, `LC_ALL`, the variables named in `passEnv`, and their own `env`. Secrets stay in your shell; the manifest holds names only.
- `login` (top level or under `runtimeOptions`) hands the browser checks `PROOF_USERNAME` and `PROOF_PASSWORD`, read from your environment, then `<workspace>/.env`.
- `context` becomes `PROOF_CONTEXT_<KEY>`. Command output goes to `service.log` in the run's directory.
- Commands run as you through `sh -c`, so review a manifest as you would a script.

## Write a custom runtime

When a project needs more than commands (a database snapshot, a build cache, or a container stack), supply a trusted local ESM module with `--runtime`, `PROOFS_RUNTIME` or `.proofs-runtime/runtime.mjs`. A manifest never selects code. Export `startSandbox` (required, returning `{ env, close }` with loopback `PROOF_<NAME>_URL` origins) and optional `preflight` and `captureDataset` hooks. See [`docs/custom-runtime.md`](docs/custom-runtime.md) for the complete ESM template, return `env` rules, rollback pattern, and `proofSafe` error handling.

**Trust boundary:** the runtime and the authored browser steps run as your OS user. Review them first; this is not a sandbox. The harness restricts the adapters' HTTP destinations and the environment it passes them. Your runtime must keep its listeners and state private and run the pinned code. Never point a proof at production, shared dev or a customer system, and don't reuse ordinary app credentials. If you can't isolate it, block the run.

## Run output

Each run writes one folder, `<out>/<ID>/<run-id>/` (`<out>` is `.proofs-out/` beside the `.proofs/` that holds the ticket):

```
<out>/<ID>/<run-id>/
├── report.md                 one Result per AC, plus a Screenshots section when the browser checks took any
├── screenshots/              AC1.png, AC1-2.png, ... only when the target profile's publicScreenshots rule matches the run
└── diagnostics/              private (0o700 folder, 0o600 files)
    ├── service.log           kept on failure, --debug, or any run without --redact
    ├── playwright.log, bdd/, api/
    └── screenshots/          screenshots of a run the publicScreenshots rule does not cover (kept even on a passing --redact run)
```

The browser adapter saves one screenshot per AC: the spec's own `proof.screenshot(locator, { mask })` calls, or, when a spec takes none, the final viewport of the page it used (see [`bdd/README.md`](bdd/README.md)). `<out>/runs.json`, `<out>/dashboard.html` and the ticket's `.proofs/<ID>/ledger.json` sit outside the run folder. `prune.mjs` deletes run folders older than 24 hours that `runs.json` no longer lists, screenshots included.

## How a run works

`--plan` resolves the target, the checkout commits and the proof-input digest without importing the runtime or writing output. A live run freezes the checks, ACs and CSVs, starts the target once (a sandbox for `--worktree`, nothing for `--url`), then runs the BDD and API adapters in turn. They share that run's state, so use separate records or restore what you change. Each adapter has a five-minute limit after startup.

To compare a base and a feature, run the same ticket on each checkout and compare the `Proof inputs digest` in the two **reports**: it covers checks, ACs and CSVs, **not** runtime code, checkout commits or the dataset, so record those differences separately. It hashes only the adapters that run, which the line names (`adapters: bdd, api`), so `--only` changes it: give both runs the same `--only`. `--plan` prints the same value as the report for the same checks and flags; a plan without `--only` and a run with `--only bdd` differ whenever `api/` holds checks.

## Directory layout

| Path | Purpose |
| --- | --- |
| `run.mjs` | Main CLI entry point (`--worktree`, `--url`, `--target`, `--persona`, `--source`, `--context`, `--plan`, `--check`, `--serve`, `--summary`, `--before`, `--after`, `--only`, `--ac`, `--debug`, `--redact`, `--help`). |
| `lib/` | Argument parsing and offline preflight (`inputs.mjs`), target profiles and capabilities (`targets.mjs`), data sources and qualification (`sources.mjs`), input snapshot/digest (`snapshot.mjs`), origin validation (`origins.mjs`), command formatting/masking (`command.mjs`), evidence/report rendering (`evidence.mjs`), `runs.json` index (`runs.mjs`), live run progress (`progress.mjs`), durable per-ticket ledger (`ledger.mjs`), `--summary` matrix (`summary.mjs`), `--help` text (`help.mjs`), self-contained HTML dashboard (`dashboard.mjs`). |
| `runtime/` | Built-in local process runtime (`command.mjs`) — see [`runtime/README.md`](runtime/README.md). |
| `bdd/` | Plain Playwright browser adapter (`run.mjs`, `tags.mjs`, `fixtures.mjs`, `loopback.mjs`, `reporter.mjs`) — see [`bdd/README.md`](bdd/README.md). |
| `api/` | Declarative Bruno HTTP adapter (`run.mjs`, `validate.mjs`, `bruno.mjs`, `local-http.mjs`) — see [`api/README.md`](api/README.md). |
| `test/` | Harness unit/integration tests (`runner.test.mjs`, `targets.test.mjs`, `command-runtime.test.mjs`, `command.test.mjs`, `dashboard.test.mjs`, `progress.test.mjs`). |
| `examples/` | Self-contained end-to-end demo (`built-in-demo.mjs`). |
| `docs/` | Guides: [`workspace-setup.md`](docs/workspace-setup.md) (first-time setup), [`targets-and-sources.md`](docs/targets-and-sources.md) (profiles, personas, sources), [`custom-runtime.md`](docs/custom-runtime.md) (custom runtimes), [`debugging.md`](docs/debugging.md) (troubleshooting and `--serve` loop). |
| `dashboard.mjs` | Rebuilds the offline `.proofs-out/dashboard.html` dashboard from `runs.json`, `report.md`, and embedded text `diagnostics/` (unredacted by default; pass `--redact` to sanitize; also auto-updated during and after each run; pass `--out .proofs-out` when using a workspace-level `.proofs/`). |
| `prune.mjs` | Cleans unindexed run folders older than 24 hours from `.proofs-out/` (`--yes` to delete; pass `--out .proofs-out` for a workspace-level `.proofs/`). |
| `CHANGELOG.md` | Notable changes to the harness. |

## License

[MIT](LICENSE)
