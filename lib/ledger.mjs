import { readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { formatCommand } from './command.mjs';
import { withLock } from './runs.mjs';

// A durable record of every run of a ticket, kept beside its inputs at .proofs/<ID>/ledger.json.
// Unlike .proofs-out/runs.json it is never pruned, so `--summary` can merge local, dev, UAT and live runs made in
// separate sessions weeks apart. By default it records full unredacted details (written 0o600); under `--redact`
// it writes a secret-free subset with masked commands (written 0o644).
export const LEDGER = 'ledger.json';
const STATUSES = new Set(['pass', 'fail', 'blocked', 'uncovered', 'skipped', 'na']);

const insideWorkspace = (workspace, path) => {
  const rel = relative(workspace, path);
  return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : null;
};

function extractContext(input) {
  const raw = input.context ?? input.runtimeOptions?.context;
  if (raw && typeof raw === 'object' && Object.keys(raw).length) {
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value !== 'string') continue;
      const clean = key.startsWith('PROOF_CONTEXT_') ? key.slice(14).toLowerCase() : key;
      out[clean] = value;
    }
    if (Object.keys(out).length) return out;
  }
  if (input.target?.env) {
    const out = {};
    for (const [key, value] of Object.entries(input.target.env)) {
      if (/^PROOF_CONTEXT_[A-Z0-9_]+$/.test(key) && typeof value === 'string') {
        out[key.slice(14).toLowerCase()] = value;
      }
    }
    if (Object.keys(out).length) return out;
  }
  return null;
}

export function ledgerEntry(input, id, { startedAt, exitCode, statuses, build, args, context: runContext, observed, issues }) {
  const redact = input.redact === true;
  const urls = input.target ? Object.fromEntries(Object.entries(input.target.env).filter(([key]) => /^PROOF_[A-Z0-9_]+_URL$/.test(key))
    .map(([key, origin]) => [key.slice(6, -4).toLowerCase(), origin])) : {};
  const mergedContext = runContext && typeof runContext === 'object' && Object.keys(runContext).length
    ? { ...(input.context && typeof input.context === 'object' ? input.context : {}), ...runContext }
    : input.context;
  const context = redact ? null : extractContext({ ...input, context: mergedContext });
  const source = input.source ? (redact
    ? { name: input.source.name, ...input.source.parts }
    : {
        name: input.source.name,
        ...input.source.parts,
        ...(input.source.url !== undefined ? { url: input.source.url } : {}),
        ...(input.source.user !== undefined ? { user: input.source.user } : {}),
        ...(input.source.password !== undefined ? { password: input.source.password } : {}),
      }) : null;
  return {
    id, startedAt, exitCode,
    redacted: redact,
    command: formatCommand(args, { redact }),
    target: input.profile?.name ?? null,
    persona: input.persona ?? null,
    mode: input.target ? 'url' : 'worktree',
    ...(input.target ? { urls, branch: input.target.branch ?? null } : {}),
    ...(context ? { context } : {}),
    ...(input.worktrees.length ? {
      worktrees: input.worktrees.map(({ app, sha, dirty, repo, branch }) => {
        const repoPath = insideWorkspace(input.workspace, repo) ?? (redact ? null : repo);
        return {
          app, sha, dirty,
          ...(branch ? { branch } : {}),
          ...(repoPath ? { repo: repoPath } : {}),
        };
      }),
    } : {}),
    ...(!redact && input.login ? { login: input.login } : {}),
    ...(source ? { source } : {}),
    ...(!redact && Array.isArray(input.recorded) && input.recorded.length ? { recorded: input.recorded } : {}),
    build: build ?? null,
    digest: input.proofDigest,
    partial: input.selectedAcs.length > 0,
    debug: input.debug === true,
    results: statuses,
    ...(!redact && observed && typeof observed === 'object' && Object.keys(observed).length ? { observed } : {}),
    ...(!redact && Array.isArray(issues) && issues.length ? { issues } : {}),
  };
}

export async function readLedger(ticketDir) {
  try {
    const parsed = JSON.parse(await readFile(join(ticketDir, LEDGER), 'utf8'));
    if (!Array.isArray(parsed?.runs)) return [];
    return parsed.runs.filter(entry => entry && typeof entry.id === 'string' && entry.results && typeof entry.results === 'object' &&
      Object.values(entry.results).every(status => STATUSES.has(status)));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error(`.proofs/<ID>/${LEDGER} is not valid JSON; fix or remove it.`);
  }
}

export async function appendLedger(ticketDir, ticket, entry) {
  await withLock(ticketDir, async () => {
    const runs = await readLedger(ticketDir);
    runs.push(entry);
    const path = join(ticketDir, LEDGER);
    const temp = `${path}.${process.pid}.tmp`;
    const mode = runs.some(run => run.redacted === false) ? 0o600 : 0o644;
    await writeFile(temp, `${JSON.stringify({ ticket, runs }, null, 2)}\n`, { mode });
    await rename(temp, path);
  });
}
