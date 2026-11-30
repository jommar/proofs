// Zero-code demo of the whole workflow, using the acme-1 checks and a tiny inventory app:
//   1. --worktree <base>:    the checks run against the base checkout and the claims fail.
//   2. --worktree <feature>: the same checks run against the feature checkout and pass.
//   3. --url app=<origin>:   the same checks run against an already-running copy of the feature build,
//      served on this machine's network address, the way a dev or UAT environment would be.
//   4. --summary:            the ticket's ledger merges the three runs into one AC x target matrix.
// The built-in runtime starts the checkouts from the manifest alone: no --runtime flag, no custom module.
//   node examples/built-in-demo.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const runner = fileURLToPath(new URL('../run.mjs', import.meta.url));
const workspace = await mkdtemp(join(await realpath(tmpdir()), 'proofs-builtin-'));
const base = join(workspace, 'base');
const feature = join(workspace, 'feature');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Proof Demo', '-c', 'user.email=proof@example.test', ...args], { encoding: 'utf8' }).trim();

// Only the item's field name changes between the base and the feature.
const server = field => `import { createServer } from 'node:http';
const item = { ${field}: true };
createServer((req, res) => {
  if (req.url === '/api/item') return res.setHeader('content-type', 'application/json').end(JSON.stringify(item));
  if (req.url === '/') return res.setHeader('content-type', 'text/html').end('<!doctype html><h1>' + (item.available ? 'Available' : 'Unavailable') + '</h1>');
  res.writeHead(404).end();
}).listen(Number(process.env.PORT), process.env.HOST);
`;

async function commit(dir, field) {
  await writeFile(join(dir, 'server.mjs'), server(field));
  git(dir, 'add', 'server.mjs');
  git(dir, 'commit', '-qm', `Use ${field}`);
}

// Runs the harness; a failing run exits nonzero, which is expected for the base checkout.
async function proof(...target) {
  const { stdout, stderr = '' } = await promisify(execFile)(process.execPath, [runner, 'ACME-1', '--workspace', workspace, ...target]).catch(error => error);
  // The run's console lines (run id, pid, phases, one result per AC) go to stderr; pass them through.
  process.stderr.write(stderr);
  const reportPath = stdout?.match(/^Report: (.+)$/m)?.[1];
  assert.ok(reportPath, 'The run did not produce a report');
  const report = await readFile(reportPath, 'utf8');
  const results = Object.fromEntries(['AC1', 'AC2'].map(id => [id, report.split('\n').find(line => line.startsWith(`| ${id} — `)).split('|')[2].trim()]));
  for (const [id, result] of Object.entries(results)) assert.match(stderr, new RegExp(`^${id} ${result.split(' — ')[0]}$`, 'm'), `${id}'s console line matches the report`);
  return { report, results, runDir: dirname(reportPath) };
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer().once('error', reject).listen(0, () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

try {
  await mkdir(base);
  git(base, 'init', '-q', '-b', 'main');
  await commit(base, 'ready');
  git(base, 'worktree', 'add', '-q', '-b', 'feature', feature);
  await commit(feature, 'available');

  const ticket = join(workspace, '.proofs', 'ACME-1');
  await cp(new URL('./acme-1/', import.meta.url), ticket, { recursive: true });
  await writeFile(join(ticket, 'manifest.json'), JSON.stringify({
    acs: [
      { id: 'AC1', claim: 'A stocked item is labeled Available in the browser.' },
      { id: 'AC2', claim: 'The inventory API returns available as true for a stocked item.' },
    ],
    runtimeOptions: { services: { app: { app: 'inventory', start: 'node server.mjs' } } },
  }, null, 2));
  // A profile for the running copy whose publicScreenshots rule matches its (demo) tenant.
  await writeFile(join(workspace, '.proofs', 'targets.json'), JSON.stringify({ targets: {
    served: { urls: { app: null }, context: { tenant: 'demo-store' }, publicScreenshots: { tenant: '^demo-' } },
  } }, null, 2));

  const onBase = await proof('--worktree', base);
  console.log(onBase.report.trimEnd());
  for (const [id, result] of Object.entries(onBase.results)) assert.ok(result.startsWith('Fail'), `${id} should fail on the base checkout: ${result}`);
  console.log('\nVerified: both ACs fail on the base checkout.');

  const onFeature = await proof('--worktree', feature);
  console.log(`\n${onFeature.report.split('\n').filter(line => /^(Mode|- |\| AC)/.test(line)).join('\n')}`);
  for (const [id, result] of Object.entries(onFeature.results)) assert.ok(result.startsWith('Pass'), `${id} should pass on the feature checkout: ${result}`);
  console.log('\nVerified: both ACs pass on the feature checkout, with the same checks and the built-in runtime.');
  // No target profile, so no publicScreenshots rule: the browser check's screenshot stays private.
  await access(join(onFeature.runDir, 'diagnostics', 'screenshots', 'AC1.png'));
  assert.match(onFeature.report, /## Screenshots\n\n- 1 kept privately in `diagnostics\/screenshots\/`/);
  console.log('Verified: without a publicScreenshots rule the AC1 screenshot is kept in private diagnostics.');

  // Serve the feature build ourselves and point the checks at its (non-loopback, when available) address.
  const lan = Object.values(networkInterfaces()).flat().find(entry => entry && entry.family === 'IPv4' && !entry.internal)?.address;
  const host = lan ?? '127.0.0.1';
  const port = await freePort();
  const served = spawn(process.execPath, ['server.mjs'], { cwd: feature, env: { PATH: process.env.PATH, PORT: String(port), HOST: '0.0.0.0' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 40 && !(await fetch(`http://${host}:${port}/api/item`).then(response => response.ok, () => false)); i++) await new Promise(resolve => setTimeout(resolve, 100));
    const onUrl = await proof('--target', 'served', '--url', `app=http://${host}:${port}`);
    console.log(`\n${onUrl.report.split('\n').filter(line => /^(Mode|- |\| AC)/.test(line)).join('\n')}`);
    for (const [id, result] of Object.entries(onUrl.results)) assert.ok(result.startsWith('Pass'), `${id} should pass against the running environment: ${result}`);
    console.log(`\nVerified: the same checks pass against a running URL (${lan ? 'non-loopback address' : 'loopback; no network interface found'}).`);
    await access(join(onUrl.runDir, 'screenshots', 'AC1.png'));
    assert.match(onUrl.report, /- AC1: \[AC1\.png\]\(screenshots\/AC1\.png\)/);
    console.log('Verified: the profile\'s publicScreenshots rule matched, so the AC1 screenshot sits beside report.md and is linked.');
  } finally {
    served.kill('SIGTERM');
  }

  const { stdout: summary } = await promisify(execFile)(process.execPath, [runner, 'ACME-1', '--workspace', workspace, '--summary']);
  console.log(`\n${summary.split('\n').filter(line => line.startsWith('|')).join('\n')}`);
  assert.match(summary, /\| AC1 — .* \| Fail \| Pass \| Pass \| Delivered \|/, 'the summary orders base and feature by Git ancestry');
  console.log('\nVerified: --summary shows the base as Before, the feature as After, and the running URL beside them.');
} finally {
  await rm(workspace, { recursive: true, force: true });
}
