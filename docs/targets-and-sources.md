# Target Profiles, Personas, and Data Sources

A target profile file (`.proofs/targets.json`) defines each environment once so the same ticket checks can run locally, on dev, on UAT, or on live using `--target <name>`, and `--summary` can merge all of them into one table.

## File location and safety rules

- Place `targets.json` in `.proofs/targets.json` (beside the ticket's `.proofs/<ID>/`, or in `<workspace>/.proofs/targets.json`).
- It is designed to be **tracked in Git** and **secret-free**: `validateProfile` rejects any unknown field so a stray `password` or token cannot slip in.
- Maximum file size is 256 KiB.

## Complete `targets.json` example

```json
{
  "targets": {
    "local": {
      "description": "Local sandbox started from --worktree checkouts.",
      "login": { "usernameEnv": "APP_LOCAL_USER", "passwordEnv": "APP_LOCAL_PASS" },
      "personas": {
        "admin": {},
        "driver": { "usernameEnv": "APP_DRIVER_USER", "passwordEnv": "APP_DRIVER_PASS" }
      },
      "defaultPersona": "admin",
      "capabilities": { "db": true, "faultInjection": true, "writes": true },
      "sourceEnv": "APP_SOURCE_URL",
      "sources": {
        "seed": {
          "description": "Local synthetic seed database",
          "kind": "mysql",
          "host": "127.0.0.1",
          "port": 3307,
          "database": "seed_demo",
          "user": "readonly_user",
          "passwordEnv": "SEED_DB_PASSWORD"
        },
        "uat_snapshot": {
          "description": "Read-only UAT snapshot via short-lived token",
          "kind": "mysql",
          "host": "uat-ro.internal",
          "port": 3306,
          "database": "demo_tenant",
          "user": "ro_iam",
          "passwordCommand": "my-db-token-helper --host uat-ro.internal"
        }
      },
      "defaultSource": "seed"
    },
    "dev": {
      "description": "Shared dev environment.",
      "urls": {
        "web": "https://dev.example.com",
        "api": "https://api.dev.example.com"
      },
      "context": { "tenant": null },
      "login": { "usernameEnv": "APP_DEV_USER", "passwordEnv": "APP_DEV_PASS" },
      "capabilities": { "writes": true },
      "version": { "url": "api", "path": "/version", "field": "commit" }
    },
    "uat": {
      "description": "Read-only UAT environment.",
      "urls": {
        "web": "https://uat.example.com",
        "api": "https://api.uat.example.com"
      },
      "context": { "tenant": null },
      "login": { "usernameEnv": "APP_UAT_USER", "passwordEnv": "APP_UAT_PASS" },
      "capabilities": { "writes": false },
      "version": { "url": "api", "path": "/version", "field": "commit" }
    }
  }
}
```

## Allowed profile fields

| Field | Purpose |
| --- | --- |
| `description` | Short human-readable note for `--plan` and docs. |
| `urls` | Present for running environments (`--url` mode); omit for local `--worktree` profiles. Map of names to `http(s)://host[:port]` origins, or `null` to require `--url <name>=<origin>`. |
| `context` | Non-secret `key: value` strings exposed as `PROOF_CONTEXT_<KEY>` in both `--url` and `--worktree` runs (in `--worktree` mode, merged lowest-to-highest: `manifest.runtimeOptions.context` < `profile.context` defaults < CLI `--context`). Set a key to `null` to require `--context key=value` at runtime (useful for tenant slugs). |
| `insecureTls` | Boolean (`true` skips TLS verification for local self-signed certs in `--url` runs; ignored in `--worktree` mode). |
| `login` | `{ "usernameEnv": "...", "passwordEnv": "..." }` (env variable names only). |
| `personas` | Map of persona names to `{ usernameEnv, passwordEnv }`, or `{}` to reuse the profile's `login`. |
| `defaultPersona` | Must match a key in `personas`. |
| `capabilities` | Map of capability names to booleans. Anything omitted is `false`, except `writes` which defaults to `true` for local profiles and `false` for `urls` profiles. |
| `sourceEnv` | Env variable handed to the runtime for the chosen data source URL (default `PROOF_SOURCE_URL`). |
| `sources` | Map of named read-only data sources (`kind`, `host`, `port`, `database`, `user`, plus `passwordEnv` or `passwordCommand`, and optional `description`). |
| `defaultSource` | Default key in `sources` when neither `--source` nor a raw `sourceEnv` value is set. |
| `version` | `{ "url": "<originName>", "path": "/version", "field": "commit" }` (`field` optional) to record the served build and support `--expect-commit <sha>`. |
| `publicScreenshots` | Map of context keys (or `"source"`, the local data source name) to regular expressions, e.g. `{ "tenant": "^demo" }`. When every named key matches the run, browser screenshots are written beside `report.md` and linked from it; otherwise (or without this field) they stay in the private `diagnostics/screenshots/`. Name only test or demo tenants here: a screenshot shows whatever data the page shows. |

Explicit CLI flags (`--url`, `--context`, `--login`, `--insecure-tls`, `--persona`, `--source`) always override the profile. `--context` works in both `--url` and `--worktree` modes; `--branch` and `--insecure-tls` apply only in `--url` mode and are rejected with `--worktree`.

## Personas, capabilities, and writes

Each AC in `manifest.json` can declare what it needs:

```json
{
  "id": "AC3",
  "claim": "An admin can archive an open order.",
  "requires": ["db"],
  "writes": true,
  "persona": "admin"
}
```

- Run one persona at a time (`--persona admin`, then `--persona driver`). Use `--summary` to combine them.
- If an AC does not apply to the chosen target or persona, the harness skips it before invoking adapters and marks it `Not applicable here` (`capability_missing`, `writes_denied`, or `persona_mismatch`). That status does not fail the exit code.
- This guard is declarative: setup scripts and checks still run as your OS user, so mark every mutating check with `"writes": true`.

## Data sources and qualification probes

For local runs, the harness never connects to a database itself. It resolves the source URL into `sourceEnv` (and `PROOF_SOURCE_NAME`), and your setup script or custom runtime dumps and loads it into a disposable scratch DB that it drops on teardown.

Source selection precedence:
1. `--source <name>` (always wins, even over a raw `sourceEnv` in your shell)
2. A raw URL already set in `sourceEnv` in your shell
3. `defaultSource` from the profile

### Declaring `sourceRequires` in a ticket manifest

When a ticket's checks depend on specific baseline data in the source DB, declare `sourceRequires` in `.proofs/<ID>/manifest.json`:

```json
"sourceRequires": {
  "probe": "setup/probe.cjs",
  "checks": [
    { "id": "has_open_order", "description": "At least one open order exists" }
  ],
  "known": {
    "uat_snapshot": { "qualifies": false, "reason": "too_large" }
  }
}
```

During `--plan` and `--check`, the harness runs `probe` against each configured source (with `PROOF_SOURCE_URL` and `PROOF_SOURCE_CHECKS` in its environment) and prints `qualifies`, `does not qualify`, or `unknown` per source.

A probe script must be **read-only** and print one JSON line per check on stdout with `id`, `ok`, and optional `reason` (to stay compatible with `--redact`, keep `reason` as a short `snake_case` code starting with `a-z`, up to 48 chars, with no extra fields):

```js
// .proofs/<ID>/setup/probe.cjs
const checks = JSON.parse(process.env.PROOF_SOURCE_CHECKS || '[]');
// Query process.env.PROOF_SOURCE_URL read-only (never print row values or credentials).
for (const c of checks) {
  console.log(JSON.stringify({ id: c.id, ok: true }));
}
```

By default (unredacted), extra JSON fields, freeform string `reason` values, and probe/`passwordCommand` stderr are allowed for debugging. Under `--redact`, any extra JSON field or non-`snake_case` `reason` is rejected and stderr is discarded so a probe cannot leak row values or secrets into `--plan` or `--check` output.
