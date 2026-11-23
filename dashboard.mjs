import { fileURLToPath, pathToFileURL } from 'node:url';
import { InvalidRunsIndexError, UnsafeOutputDirError, writeDashboard } from './lib/dashboard.mjs';

// Builds a self-contained .proofs-out/dashboard.html from runs.json, report.md, and diagnostics/.
// Usage: node proofs/dashboard.mjs [--out <.proofs-out dir>] [--redact]
const args = process.argv.slice(2);
let out;
let redact = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--redact' && !redact) {
    redact = true;
  } else if (args[i] === '--out' && out === undefined && args[i + 1] && !args[i + 1].startsWith('-')) {
    out = args[++i];
  } else {
    console.error('Usage: node proofs/dashboard.mjs [--out <.proofs-out dir>] [--redact]');
    process.exit(2);
  }
}
if (out === undefined) out = fileURLToPath(new URL('.proofs-out', import.meta.url));

try {
  const { path, ticketCount, runCount } = await writeDashboard(out, { redact });
  console.log(`Dashboard: ${path} (${ticketCount} ticket(s), ${runCount} run(s))`);
  console.log(`Open: ${pathToFileURL(path).href}`);
} catch (error) {
  if (error instanceof UnsafeOutputDirError) {
    console.error(`Refused unsafe output directory (${out}): it must be a private directory owned by you.`);
  } else if (error?.code === 'ENOENT') {
    console.error(`Cannot read ${out}/runs.json; run a proof first so the index exists.`);
  } else if (error instanceof SyntaxError || error instanceof InvalidRunsIndexError) {
    console.error(`Cannot parse ${out}/runs.json; the index file is corrupted or invalid.`);
  } else {
    console.error(redact ? `Cannot write ${out}/dashboard.html.` : `Cannot write ${out}/dashboard.html: ${error?.message ?? error}`);
  }
  process.exit(1);
}
