# First-Time Workspace Setup

Use this checklist when adopting `proofs` in a fresh workspace or on a new machine. The harness itself stays project-agnostic; workspace-specific ticket checks, target profiles, and optional custom runtimes live in the consuming workspace.

## What lives where

| Path | Who creates it | Pre-create? | Track in Git? |
| --- | --- | --- | --- |
| `.proofs/` | You or an agent | Yes (workspace root) | Optional (private by default, or selectively track profiles, shared helpers, and tickets) |
| `.proofs/targets.json` | You or an agent | Optional (if you use `--target`) | Yes (secret-free; unknown keys are rejected) |
| `.proofs/<ID>/` | Agent / author per ticket | No (created per ticket) | Optional (never commit secrets or real customer data; ignore `ledger.json` unless you run with `--redact`) |
| `.proofs-out/` | `run.mjs` automatically (`0o700`) | **No** | **Never** (contains reports, runs index, and private `diagnostics/`) |
| `.proofs-runtime/` | You or an agent | **No** (only if you outgrow the built-in runtime) | Optional (track only non-secret runtime modules) |
| `.env` | You (local credentials) | Optional (if not exported in shell) | **Never** |

## 0. Place `proofs/` in your workspace

Prerequisites: **Linux**, Node.js 22+, and Git. (Windows is unsupported; on macOS, export `PLAYWRIGHT_BROWSERS_PATH="$HOME/Library/Caches/ms-playwright"` because `run.mjs` defaults to `~/.cache/ms-playwright`.)

Clone `proofs` as a sibling checkout inside your workspace root (and add `/proofs/` to the workspace `.gitignore`), add it as a Git submodule, or keep it outside the workspace and invoke `node /path/to/proofs/run.mjs`. The examples below assume `<workspace>/proofs/`.

## 1. Install harness dependencies

From the `proofs/` directory:

```bash
npm --prefix api ci
npm --prefix bdd ci
npm --prefix bdd exec -- playwright install chromium
```

Optional smoke test (starts a tiny self-contained demo app with no external services):

```bash
node examples/built-in-demo.mjs
```

## 2. Add `.gitignore` rules before the first run

In your workspace root `.gitignore`, always ignore `.proofs-out/` and `.env`. Choose one of two tracking models for `.proofs/` and `.proofs-runtime/`:

**Option A: Keep all proof files local (private by default)**

```gitignore
/.proofs/
/.proofs-out/
/.proofs-runtime/
/.env
```

**Option B: Track shared profiles, helpers, or a custom runtime in the workspace repo**

```gitignore
/.proofs-out/
/.proofs/*
!/.proofs/targets.json
!/.proofs/_shared/
# Add !/.proofs/<ID>/ for any ticket folder you want to track in Git.
/.proofs/**/node_modules/
/.proofs/**/.runs.lock/
/.proofs/**/*.tmp
# Ignore ledger.json unless every run uses --redact (default ledger.json is unredacted, mode 0o600).
/.proofs/**/ledger.json
/.proofs-runtime/*
!/.proofs-runtime/runtime.mjs
!/.proofs-runtime/README.md
/.env
```

(Name a custom runtime `.proofs-runtime/runtime.mjs` for automatic discovery, or use another name and pass `--runtime <path>` / `PROOFS_RUNTIME`.)

## 3. Create `.proofs/` in one home

Pick **one** location for ticket checks:

- **Workspace root (`<workspace>/.proofs/`):** recommended when you want to track `targets.json`, shared helpers, or ticket checks in your workspace repo while keeping `proofs/` clean.
- **Inside the harness (`proofs/.proofs/`):** fine for throwaway local checks (already gitignored by `proofs/.gitignore`).

If a ticket folder exists in both places, `proofs/.proofs/<ID>/` takes precedence over `<workspace>/.proofs/<ID>/`. Do not duplicate ticket folders across both.

To initialize the workspace-level directory:

```bash
mkdir -p .proofs
```

## 4. Scaffold `.proofs/targets.json` (optional)

If your project has named environments (for example `local`, `dev`, `uat`), create `.proofs/targets.json` once so every ticket can run with `--target <name>` instead of repeating URLs and login variable names. See [`targets-and-sources.md`](targets-and-sources.md) for the full schema.

```json
{
  "targets": {
    "local": {
      "login": { "usernameEnv": "APP_USER", "passwordEnv": "APP_PASS" },
      "capabilities": { "db": true, "writes": true }
    },
    "dev": {
      "urls": { "app": "https://dev.example.com" },
      "login": { "usernameEnv": "APP_DEV_USER", "passwordEnv": "APP_DEV_PASS" },
      "capabilities": { "writes": true }
    }
  }
}
```

Never place secret values in `targets.json`, only the environment variable names that hold them. Supply the actual values in your shell environment or in `<workspace>/.env` (plain `KEY=VALUE` lines).

## What NOT to pre-create

- **`.proofs-out/`:** Let `run.mjs` create it on the first run so it gets `0o700` permissions automatically.
- **`.proofs-runtime/`:** Skip it until you need custom startup, database snapshot, or container orchestration beyond the built-in `runtimeOptions.services` runtime. When you do need one, see [`custom-runtime.md`](custom-runtime.md).
- **Empty ticket folders:** Create `.proofs/<ID>/` (`manifest.json`, `bdd/`, `api/`, `fixtures/`) organically when authoring checks for a real ticket. See [Write a ticket's proofs](../README.md#write-a-tickets-proofs) and [`SKILL.md`](../SKILL.md).

## 5. Verify

From your workspace root:

```bash
node proofs/run.mjs --help
```

This prints the CLI flags, examples, and any ticket folders discovered in `<workspace>/.proofs/` and `proofs/.proofs/`.
