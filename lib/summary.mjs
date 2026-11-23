import { applicability, capabilitiesFor } from './targets.mjs';

// `run.mjs <ID> --summary`: merge the ticket's durable ledger into one AC x target matrix and a comment ready to
// paste into a ticket tracker. Only complete runs count (no --ac filter, no --debug). For each target it takes the
// latest run per persona and, per AC, the latest of those where the AC applied. Two local runs on different commits
// become Before/After when Git shows one commit is an ancestor of the other.
const LABEL = { pass: 'Pass', fail: 'Fail', blocked: 'Blocked', uncovered: 'Uncovered', skipped: 'Skipped', na: 'N/A' };
const short = sha => String(sha ?? '').slice(0, 7);
const cell = status => LABEL[status] ?? '—';
const escape = value => String(value).replace(/[\\|`*_[\]<>]/g, '\\$&');

const groupKey = entry => entry.target ?? (entry.mode === 'worktree' ? 'local' : `url ${Object.values(entry.urls ?? {}).sort().join(' ')}`);
const groupLabel = entry => entry.target ?? (entry.mode === 'worktree' ? 'local' : (() => {
  try { return new URL(Object.values(entry.urls ?? {})[0]).host; } catch { return 'url'; }
})());
const signature = entry => (entry.worktrees ?? []).map(({ app, sha }) => `${app}@${sha}`).sort().join(' ');
const setLabel = set => (set[0].worktrees ?? []).map(({ app, sha }) => `${app}@${short(sha)}`).join(', ');
const newestFirst = (a, b) => String(b.startedAt).localeCompare(String(a.startedAt));

function latestPerPersona(runs) {
  const seen = new Map();
  for (const run of [...runs].sort(newestFirst)) if (!seen.has(run.persona ?? '')) seen.set(run.persona ?? '', run);
  return [...seen.values()];
}

function mergeStatus(runs, ac) {
  let na = false;
  for (const run of [...runs].sort(newestFirst)) {
    const status = run.results[ac];
    if (status === 'na') na = true;
    else if (status) return status;
  }
  return na ? 'na' : 'missing';
}

// Order two local commit sets as base and feature, or return null when Git cannot tell.
function orderLocal(a, b, isAncestor) {
  for (const left of a.worktrees ?? []) {
    const right = (b.worktrees ?? []).find(({ app }) => app === left.app);
    if (!right || right.sha === left.sha) continue;
    const repo = left.repo ?? right.repo;
    if (!repo) continue;
    if (isAncestor(repo, left.sha, right.sha) === true) return [a, b];
    if (isAncestor(repo, right.sha, left.sha) === true) return [b, a];
  }
  return null;
}

function matchesSha(set, prefix) {
  const needle = String(prefix).toLowerCase();
  return (set[0].worktrees ?? []).some(({ sha }) => String(sha ?? '').toLowerCase().startsWith(needle));
}

function oldestAncestorOf(targetSet, candidates, isAncestor) {
  const ancestors = candidates.filter(cand => orderLocal(cand[0], targetSet[0], isAncestor)?.[0] === cand[0]);
  if (!ancestors.length) return null;
  let oldest = ancestors[0];
  for (const cand of ancestors.slice(1)) {
    if (orderLocal(cand[0], oldest[0], isAncestor)?.[0] === cand[0]) oldest = cand;
  }
  return oldest;
}

function columnsFor(runs, isAncestor, { beforeSha, afterSha, warnings } = {}) {
  const label = groupLabel(runs[0]);
  const target = runs[0].target ?? null;
  if (runs[0].mode !== 'worktree') return [{ label, target, runs: latestPerPersona(runs) }];
  const bySignature = new Map();
  for (const run of [...runs].sort(newestFirst)) {
    if (!bySignature.has(signature(run))) bySignature.set(signature(run), []);
    bySignature.get(signature(run)).push(run);
  }
  const sets = [...bySignature.values()];
  if (sets.length === 1) {
    if (beforeSha && !matchesSha(sets[0], beforeSha)) throw new Error(`No local commit set in the ledger matches --before ${beforeSha}.`);
    if (afterSha && !matchesSha(sets[0], afterSha)) throw new Error(`No local commit set in the ledger matches --after ${afterSha}.`);
    if (beforeSha && afterSha) throw new Error(`--before ${beforeSha} and --after ${afterSha} resolve to the same local commit set (${setLabel(sets[0])}).`);
    return [{ label, target, runs: latestPerPersona(sets[0]) }];
  }
  if (beforeSha || afterSha) {
    let beforeSet;
    let afterSet;
    if (beforeSha && afterSha) {
      beforeSet = sets.find(set => matchesSha(set, beforeSha));
      if (!beforeSet) throw new Error(`No local commit set in the ledger matches --before ${beforeSha}.`);
      afterSet = sets.find(set => matchesSha(set, afterSha));
      if (!afterSet) throw new Error(`No local commit set in the ledger matches --after ${afterSha}.`);
      if (beforeSet === afterSet) {
        throw new Error(`--before ${beforeSha} and --after ${afterSha} resolve to the same local commit set (${setLabel(beforeSet)}).`);
      }
    } else if (beforeSha) {
      beforeSet = sets.find(set => matchesSha(set, beforeSha));
      if (!beforeSet) throw new Error(`No local commit set in the ledger matches --before ${beforeSha}.`);
      afterSet = sets.find(set => set !== beforeSet);
    } else {
      afterSet = sets.find(set => matchesSha(set, afterSha));
      if (!afterSet) throw new Error(`No local commit set in the ledger matches --after ${afterSha}.`);
      const others = sets.filter(set => set !== afterSet);
      beforeSet = oldestAncestorOf(afterSet, others, isAncestor) ?? others[0];
    }
    return [
      { label: `${label} before`, role: 'before', target, runs: latestPerPersona(beforeSet) },
      { label: `${label} after`, role: 'after', target, runs: latestPerPersona(afterSet) },
    ];
  }
  const [newest, previous] = sets;
  if (sets.length > 2) {
    const oldest = oldestAncestorOf(newest, sets.slice(1), isAncestor);
    if (oldest) {
      const omitted = sets.filter(set => set !== oldest && set !== newest);
      warnings?.push(`${sets.length} local commit sets in the ledger; comparing oldest ancestor (${setLabel(oldest)}) to newest (${setLabel(newest)}). Omitted: ${omitted.map(setLabel).join('; ')}. Pass --before <sha> and --after <sha> to pick specific commits.`);
      return [
        { label: `${label} before`, role: 'before', target, runs: latestPerPersona(oldest) },
        { label: `${label} after`, role: 'after', target, runs: latestPerPersona(newest) },
      ];
    }
    const omitted = sets.slice(2);
    warnings?.push(`${sets.length} local commit sets in the ledger; no ancestor of ${setLabel(newest)} was found, so comparing the two most recent sets (${setLabel(previous)} and ${setLabel(newest)}). Omitted: ${omitted.map(setLabel).join('; ')}. Pass --before <sha> and --after <sha> to pick specific commits.`);
  }
  const ordered = orderLocal(previous[0], newest[0], isAncestor);
  if (ordered) {
    const [base] = ordered;
    const [before, after] = base === previous[0] ? [previous, newest] : [newest, previous];
    return [
      { label: `${label} before`, role: 'before', target, runs: latestPerPersona(before) },
      { label: `${label} after`, role: 'after', target, runs: latestPerPersona(after) },
    ];
  }
  return [newest, previous].map(set => ({
    label: `${label} @${(set[0].worktrees ?? []).map(({ sha }) => short(sha)).join('+')}`,
    target,
    runs: latestPerPersona(set),
  }));
}

function resolveCell(col, ac, profiles) {
  const status = mergeStatus(col.runs, ac.id);
  if (status !== 'na') return { status, text: cell(status) };
  const profile = col.target ? profiles[col.target] ?? null : null;
  const urlMode = col.runs[0].mode === 'url';
  const wanted = ac.persona ?? profile?.defaultPersona ?? null;
  if (wanted !== null) {
    const ranWanted = col.runs.some(run => (run.persona ?? profile?.defaultPersona ?? null) === wanted);
    if (!ranWanted) {
      const reasons = applicability([ac], capabilitiesFor(profile, urlMode), wanted, profile?.defaultPersona ?? null);
      if (!reasons.size) return { status: 'not_run', text: `Not run (${wanted})`, missingPersona: wanted };
    }
  }
  return { status: 'na', text: cell('na') };
}

function verdict(before, after) {
  if (before === 'fail' && after === 'pass') return 'Delivered';
  if (before === 'pass' && after === 'pass') return 'Holds (base already passed)';
  if (before === 'fail' && after === 'fail') return 'Not met';
  if (before === 'pass' && after === 'fail') return 'Regression';
  if (before === 'na' && after === 'na') return 'N/A';
  return 'Not comparable';
}

function describeColumn({ label, runs }) {
  const run = [...runs].sort(newestFirst)[0];
  const parts = [];
  if (run.mode === 'worktree') parts.push((run.worktrees ?? []).map(({ app, sha, dirty }) => `${app}@${short(sha)}${dirty ? ' (dirty checkout)' : ''}`).join(', '));
  else parts.push(Object.values(run.urls ?? {}).join(', '));
  if (run.build) parts.push(`build ${run.build}`);
  if (run.source) parts.push(`source ${run.source.name}`);
  const personas = runs.map(({ persona }) => persona ?? 'default');
  parts.push(`persona${personas.length > 1 ? 's' : ''} ${personas.join(', ')}`);
  // Date and short id per run, in persona order, so each column can be traced to the runs it came from.
  parts.push(`run${runs.length > 1 ? 's' : ''} ${runs.map(({ startedAt, id }) => `${String(startedAt).slice(0, 10)} ${String(id).slice(0, 8)}`).join(', ')}`);
  return `- ${label}: ${parts.join('; ')}`;
}

// Before and After are the latest runs of each commit set in the whole ledger, so they can come from different
// sessions. Runs on different UTC dates (which every pair more than 24 hours apart is) get one line saying so.
function sessionGapNote(before, after) {
  const starts = [...before.runs, ...after.runs].map(({ startedAt }) => Date.parse(startedAt)).filter(Number.isFinite);
  const dates = [...new Set(starts.map(ms => new Date(ms).toISOString().slice(0, 10)))].sort();
  if (dates.length < 2) return [];
  const hours = (Math.max(...starts) - Math.min(...starts)) / 3_600_000;
  return [`- Before and after runs were started on different UTC dates (${dates.join(', ')}; up to ${hours.toFixed(1)} hours apart), so they may come from different sessions.`];
}

export function summarize({ ticket, acs, entries, profiles = {}, profileNames, isAncestor = () => undefined, before: beforeSha, after: afterSha, redact = false }) {
  const names = profileNames ?? Object.keys(profiles);
  const complete = entries.filter(entry => !entry.partial && !entry.debug);
  const groups = new Map();
  for (const entry of complete) {
    const key = groupKey(entry);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const order = [...names.filter(name => groups.has(name)), ...[...groups.keys()].filter(key => !names.includes(key))];
  // Local first, then the profile order.
  order.sort((a, b) => (groups.get(b)[0].mode === 'worktree') - (groups.get(a)[0].mode === 'worktree'));
  if ((beforeSha || afterSha) && !order.some(key => groups.get(key)[0].mode === 'worktree')) {
    throw new Error('--before and --after require at least one complete local (worktree) run in the ledger.');
  }
  const warnings = [];
  const columns = order.flatMap(key => columnsFor(groups.get(key), isAncestor, { beforeSha, afterSha, warnings }));
  const missing = names.filter(name => !groups.has(name));
  const digests = new Set(columns.flatMap(({ runs }) => runs.map(({ digest }) => digest)).filter(Boolean));
  if (digests.size > 1) warnings.push(`Proof inputs digest differs across the runs below (${[...digests].map(short).join(', ')}): the checks, ACs or CSVs changed between runs, so the columns are not like for like.`);
  const excluded = entries.length - complete.length;
  const before = columns.find(({ role }) => role === 'before');
  const after = columns.find(({ role }) => role === 'after');
  const missingPersonas = new Map();

  const header = ['AC', ...columns.map(({ label }) => label), ...(before && after ? ['Verdict'] : [])];
  const rows = acs.map(ac => {
    const resolved = columns.map(col => {
      const res = resolveCell(col, ac, profiles);
      if (res.missingPersona) {
        if (!missingPersonas.has(res.missingPersona)) missingPersonas.set(res.missingPersona, { cols: new Set(), acs: new Set() });
        const bucket = missingPersonas.get(res.missingPersona);
        bucket.cols.add(col.label);
        bucket.acs.add(ac.id);
      }
      return res;
    });
    const claimText = ac.claim.length > 70 ? `${ac.claim.slice(0, 67)}...` : ac.claim;
    const beforeIdx = before ? columns.indexOf(before) : -1;
    const afterIdx = after ? columns.indexOf(after) : -1;
    return [
      `${ac.id} — ${claimText}`,
      ...resolved.map(({ text }) => text),
      ...(before && after ? [verdict(resolved[beforeIdx].status, resolved[afterIdx].status)] : []),
    ];
  });
  for (const [persona, { cols, acs: acSet }] of missingPersonas) {
    warnings.push(`Persona "${persona}" was not run on ${[...cols].join(', ')} (${[...acSet].join(', ')}).`);
  }
  const table = [header, header.map(() => '---'), ...rows].map(cells => `| ${cells.map(escape).join(' | ')} |`);
  const notes = [
    ...columns.map(describeColumn),
    ...(before && after ? sessionGapNote(before, after) : []),
    ...missing.map(name => `- Not verified on ${name}.`),
    ...(rows.some(cells => cells.includes('N/A')) ? ['- N/A: not applicable on that target (a capability it lacks or writes it denies).'] : []),
  ];
  const digestText = digests.size === 1 ? ` (proof inputs \`sha256:${short([...digests][0])}\`)` : '';
  const comment = [`**Acceptance-criteria proofs — ${ticket}**${digestText}`, '', ...table, '', ...notes, ...warnings.map(text => `- Warning: ${text}`)].join('\n');
  const text = [
    `Summary: ${ticket} — ${complete.length} complete run(s) in the ledger${excluded ? `; ${excluded} partial (--ac) or --debug run(s) excluded` : ''}.`,
    ...warnings.map(text => `Warning: ${text}`),
    '', ...table, '', ...notes, '', 'Ticket comment (markdown):', '', comment,
  ].join('\n');
  return { text, comment, columns: columns.map(({ label }) => label), missing, warnings, complete: complete.length, redacted: redact === true };
}
