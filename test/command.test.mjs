import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as commandMod from '../lib/command.mjs';
import { writeDashboard } from '../lib/dashboard.mjs';
import { appendLedger, ledgerEntry } from '../lib/ledger.mjs';
import { recordRun } from '../lib/runs.mjs';

const { maskCommand } = commandMod;

test('maskCommand keeps the flags and masks paths, context values and URL credentials', () => {
  assert.equal(
    maskCommand(['ACME-1', '--target', 'local', '--worktree', 'app=/home/someone/repo', '--context', 'tenant=acme-co', '--persona', 'driver', '--only', 'bdd']),
    'node proofs/run.mjs ACME-1 --target local --worktree app=<dir> --context tenant=<value> --persona driver --only bdd',
  );
  const inline = maskCommand(['ACME-1', '--context=tenant=x', '--url', 'dev=https://user:pw@host.example/path', '--runtime', '/abs/runtime.mjs', '--workspace', '/w', '--worktree=/only/path']);
  assert.match(inline, /--context=tenant=<value>/);
  assert.match(inline, /--url dev=https:\/\/<redacted>@host\.example\/path/);
  assert.match(inline, /--runtime <file> --workspace <dir> --worktree=<dir>/);
  for (const leaked of ['pw', '/abs', '/only', 'user:']) assert.ok(!inline.includes(leaked), `must not contain ${leaked}`);
});

test('formatCommand preserves verbatim paths, context values and URL credentials by default and masks when redact is true', () => {
  assert.equal(typeof commandMod.formatCommand, 'function', 'formatCommand must be exported');
  const args = [
    'ACME-1', '--target', 'local', '--worktree', 'app=/home/someone/repo',
    '--context', 'tenant=acme-co', '--url', 'dev=https://user:pw@host.example/path',
    '--runtime', '/abs/runtime.mjs', '--branch', 'has space',
  ];
  const unredacted = commandMod.formatCommand(args);
  assert.equal(
    unredacted,
    "node proofs/run.mjs ACME-1 --target local --worktree app=/home/someone/repo --context tenant=acme-co --url dev=https://user:pw@host.example/path --runtime /abs/runtime.mjs --branch 'has space'",
  );
  assert.equal(commandMod.formatCommand(args, { redact: false }), unredacted);
  assert.equal(commandMod.formatCommand(args, { redact: true }), maskCommand(args));
  for (const bad of [undefined, 'ACME-1', [], [''], [1]]) assert.equal(commandMod.formatCommand(bad), null);
});

test('maskCommand quotes odd tokens and refuses input that is not a plain argument list', () => {
  assert.equal(maskCommand(['ACME-1', '--branch', 'has space']), "node proofs/run.mjs ACME-1 --branch 'has space'");
  assert.equal(maskCommand(['ACME-1', '--ac', "it's"]), "node proofs/run.mjs ACME-1 --ac 'it'\\''s'");
  for (const bad of [undefined, 'ACME-1', [], [''], [1], ['x'.repeat(401)], Array(61).fill('a')]) assert.equal(maskCommand(bad), null);
});

test('ledgerEntry and appendLedger write unredacted 0o600 by default and secret-free 0o644 under redact', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'proof-ledger-mode-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseInput = {
    profile: { name: 'local' },
    persona: 'admin',
    target: null,
    worktrees: [{ app: 'app', sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', dirty: false, repo: '/outside/workspace/repo' }],
    workspace: '/w',
    context: { tenant: 'secret-client' },
    login: { usernameEnv: 'APP_USER', passwordEnv: 'APP_PASS', set: true, missing: [], username: 'alice', password: 'secret-login-pw' },
    recorded: [{ name: 'PROOF_FROM', state: 'set', value: 'mysql://root:dbpw@127.0.0.1:3306/db' }],
    source: { name: 'good', parts: { kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'db' }, url: 'mysql://root:dbpw@127.0.0.1:3306/db', user: 'root', password: 'dbpw' },
    proofDigest: 'abc',
    selectedAcs: [],
    debug: false,
  };
  const runMeta = {
    startedAt: '2026-11-20T10:00:00.000Z',
    exitCode: 0,
    statuses: { AC1: 'pass' },
    observed: { AC1: 'saw secret-client' },
    issues: ['raw startup detail'],
    build: null,
    args: ['ACME-1', '--target', 'local', '--context', 'tenant=secret-client'],
  };

  const unredacted = ledgerEntry({ ...baseInput, redact: false }, 'id1', runMeta);
  assert.equal(unredacted.command, 'node proofs/run.mjs ACME-1 --target local --context tenant=secret-client');
  assert.equal(unredacted.redacted, false);
  assert.equal(unredacted.worktrees[0].repo, '/outside/workspace/repo');
  assert.deepEqual(unredacted.context, { tenant: 'secret-client' });
  assert.ok(JSON.stringify(unredacted).includes('secret-login-pw'), 'unredacted ledger keeps login value');
  assert.ok(JSON.stringify(unredacted).includes('dbpw'), 'unredacted ledger keeps source credentials');
  assert.ok(JSON.stringify(unredacted).includes('saw secret-client'), 'unredacted ledger keeps observed text');
  assert.ok(JSON.stringify(unredacted).includes('raw startup detail'), 'unredacted ledger keeps issues');
  await appendLedger(dir, 'ACME-1', unredacted);
  assert.equal((await stat(join(dir, 'ledger.json'))).mode & 0o777, 0o600, 'unredacted ledger.json must be 0o600');

  const redactedDir = await mkdtemp(join(tmpdir(), 'proof-ledger-redacted-'));
  t.after(() => rm(redactedDir, { recursive: true, force: true }));
  const redacted = ledgerEntry({ ...baseInput, redact: true }, 'id2', runMeta);
  assert.equal(redacted.command, 'node proofs/run.mjs ACME-1 --target local --context tenant=<value>');
  assert.equal(redacted.redacted, true);
  assert.equal(redacted.worktrees[0].repo, undefined);
  assert.equal(redacted.context, undefined);
  assert.equal(redacted.observed, undefined);
  assert.equal(redacted.issues, undefined);
  for (const secret of ['secret-client', 'secret-login-pw', 'dbpw', 'raw startup detail', '/outside/workspace']) {
    assert.ok(!JSON.stringify(redacted).includes(secret), `redacted ledger must not contain ${secret}`);
  }
  assert.equal(ledgerEntry({ ...baseInput, redact: true }, 'id3', { startedAt: 'x', exitCode: 0, statuses: {}, build: null }).command, null);
  await appendLedger(redactedDir, 'ACME-1', redacted);
  assert.equal((await stat(join(redactedDir, 'ledger.json'))).mode & 0o777, 0o644, 'redacted ledger.json must be 0o644');
});

test('the dashboard shows unmasked commands by default and masks them under redact: true', async t => {
  const out = await mkdtemp(join(tmpdir(), 'proof-cmd-'));
  await chmod(out, 0o700);
  t.after(() => rm(out, { recursive: true, force: true }));
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await recordRun(out, 'CMD-1', id, {
    startedAt: '2026-11-20T10:00:00.000Z', exitCode: 0, type: 'worktree', worktrees: [],
    args: ['CMD-1', '--target', 'local', '--worktree', 'app=/home/someone/repo', '--context', 'tenant=secret-client'],
  });

  await writeDashboard(out);
  const unredactedHtml = await readFile(join(out, 'dashboard.html'), 'utf8');
  const unredactedData = JSON.parse(/<script id="proofs-data" type="application\/json">([\s\S]*?)<\/script>/.exec(unredactedHtml)[1]);
  assert.equal(unredactedData.runs[0].command, 'node proofs/run.mjs CMD-1 --target local --worktree app=/home/someone/repo --context tenant=secret-client');
  assert.ok(unredactedHtml.includes('secret-client'), 'default unredacted dashboard keeps tenant value');
  assert.ok(unredactedHtml.includes('/home/someone/repo'), 'default unredacted dashboard keeps local path');

  await writeDashboard(out, { redact: true });
  const redactedHtml = await readFile(join(out, 'dashboard.html'), 'utf8');
  const redactedData = JSON.parse(/<script id="proofs-data" type="application\/json">([\s\S]*?)<\/script>/.exec(redactedHtml)[1]);
  assert.equal(redactedData.runs[0].command, 'node proofs/run.mjs CMD-1 --target local --worktree app=<dir> --context tenant=<value>');
  assert.ok(!redactedHtml.includes('secret-client'), 'the tenant value must not reach the redacted page');
  assert.ok(!redactedHtml.includes('/home/someone'), 'a local path must not reach the redacted page');
});
