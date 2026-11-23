import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { appendFile, open, realpath } from 'node:fs/promises';
import { validateHeaderValue } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { localOrigin, proofContextKey, proofUrlKey } from '../lib/origins.mjs';
import { evaluateAssertion, parseRequest, prepare, responseValue, sensitiveCaptureHeaders } from './bruno.mjs';
import { exchange } from './local-http.mjs';
import { escapes, loadBrunoParser, loadManifest, privateInput } from './validate.mjs';

const require = createRequire(import.meta.url);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (item, allowed) => object(item) && Object.keys(item).every(key => allowed.includes(key));
const MAX_SNIPPET = 500;
const MAX_VALUE = 200;

function blocked(requests, observed) {
  return requests.filter(({ ac }) => ac).map(({ ac }) => ({ ac, status: 'blocked', observed }));
}

function formatValue(value) {
  if (value === undefined) return 'undefined';
  const raw = typeof value === 'string' || typeof value === 'object' ? JSON.stringify(value) : String(value);
  return raw.length > MAX_VALUE ? `${raw.slice(0, MAX_VALUE)}...` : raw;
}

function bodySnippet(response) {
  const raw = response.json ? JSON.stringify(response.body) : String(response.body ?? '');
  return raw.length > MAX_SNIPPET ? `${raw.slice(0, MAX_SNIPPET)}...` : raw;
}

function formatHeaders(headers, redact) {
  const filtered = Object.fromEntries(
    Object.entries(headers ?? {}).filter(([key]) => !redact || !sensitiveCaptureHeaders.test(key.toLowerCase())),
  );
  return JSON.stringify(filtered);
}

function formatAssertionFailure({ name, operator, expected, actual }) {
  if (['isDefined', 'isUndefined', 'isNull'].includes(operator)) {
    return `${name} ${operator} (got ${formatValue(actual)})`;
  }
  return `${name} ${operator} ${formatValue(expected)} (got ${formatValue(actual)})`;
}

async function csvVars(spec, directory) {
  if (!spec) return [];
  if (!directory || !isAbsolute(directory)) throw new Error('Missing CSV directory');
  const input = await privateInput(await realpath(directory), spec.file, 2 * 1024 * 1024);
  const { parse } = require('csv-parse/sync');
  const rows = parse(input, {
    bom: true, skip_empty_lines: true,
    columns: names => {
      if (!names.includes('case') || new Set(names).size !== names.length || names.some(name => !/^[A-Za-z_][\w]*$/.test(name))) {
        throw new Error('Invalid CSV headings');
      }
      return names;
    },
  }).filter(row => row.case === spec.case);
  if (rows.length !== 1) throw new Error('Missing or ambiguous CSV case');
  return Object.entries(rows[0]).map(([key, value]) => [`csv.${key}`, value]);
}

function assessResponse(request, response, assertions, { redact = false } = {}) {
  const { status } = response;
  if ((status === 401 || status === 403) && !request.expectAuthRejection) {
    const msg = `HTTP ${status}; authentication or authorization prevented the check`;
    return { status: 'blocked', observed: msg, diagDetail: `${msg}; body=${bodySnippet(response)}` };
  }
  if (request.bodyStatus !== undefined && status !== request.bodyStatus) {
    const redactedMsg = request.expectAuthRejection
      ? `HTTP ${status}; expected rejection status did not match; body checks not run`
      : `HTTP ${status}; response status prerequisite did not match; body checks not run`;
    const detailedMsg = request.expectAuthRejection
      ? `HTTP ${status}; expected rejection status ${request.bodyStatus}; body checks not run`
      : `HTTP ${status}; expected status ${request.bodyStatus} before body checks; body checks not run`;
    return {
      status: request.expectAuthRejection ? 'fail' : 'blocked',
      observed: redact ? redactedMsg : detailedMsg,
      diagDetail: `${detailedMsg}; body=${bodySnippet(response)}`,
    };
  }
  if (request.bodyShape && (!response.json ||
      !(request.bodyShape === 'array' ? Array.isArray(response.body) : object(response.body)))) {
    const contentType = response.headers?.['content-type'] ?? 'unknown';
    const msg = `HTTP ${status}; expected a usable JSON ${request.bodyShape}; body checks not run`;
    return {
      status: 'blocked',
      observed: redact ? msg : `${msg} (content-type: ${contentType})`,
      diagDetail: `${msg} (content-type: ${contentType}); body=${bodySnippet(response)}`,
    };
  }
  const results = assertions.map((assertion, i) => ({ index: i + 1, ...evaluateAssertion(response, assertion) }));
  const failed = results.filter(result => !result.ok);
  const count = assertions.length;
  if (failed.length) {
    const redactedMsg = `HTTP ${status}; checks ${failed.slice(0, 8).map(f => f.index).join(', ')} contradicted (${failed.length} of ${count})`;
    const detailList = failed.slice(0, 8).map(formatAssertionFailure).join('; ');
    const detailedMsg = `HTTP ${status}; ${detailList} (${failed.length} of ${count} checks contradicted)`;
    return {
      status: 'fail',
      observed: redact ? redactedMsg : detailedMsg,
      diagDetail: `${detailedMsg}; body=${bodySnippet(response)}`,
    };
  }
  const passMsg = `HTTP ${status}; all ${count} checks matched`;
  return { status: 'pass', observed: passMsg, diagDetail: passMsg };
}

function labelObservation(label, observation, privateValues, redact) {
  if (!label || (redact && privateValues.some(value => label.toLowerCase().includes(value)))) {
    return observation;
  }
  return `${observation} — ${label}`;
}

function readAuthHeaders(value, origins) {
  const headers = JSON.parse(value ?? '{}');
  if (!object(headers)) throw new Error('Invalid runtime headers');
  for (const [key, entry] of Object.entries(headers)) {
    if (!Object.hasOwn(origins, key) || !fields(entry, ['authorization', 'cookie'])) throw new Error('Invalid runtime headers');
    for (const [name, headerVal] of Object.entries(entry)) {
      if (typeof headerVal !== 'string' || !headerVal.trim()) throw new Error('Invalid runtime header value');
      validateHeaderValue(name, headerVal);
    }
  }
  return headers;
}

async function logDiag(diagFile, line) {
  if (!diagFile) return;
  await appendFile(diagFile, `${line}\n`, { mode: 0o600 }).catch(() => {});
}

async function runFolder(ticket, folder, parser, { origins, globals, runtimeHeaders, privateValues, csvDir, selectedAcs, diagFile, redact, debug }) {
  const allSpecs = Object.values(folder.requests);
  const matchingSpecs = selectedAcs ? allSpecs.filter(spec => spec.ac && selectedAcs.has(spec.ac)) : allSpecs;
  if (selectedAcs && !matchingSpecs.length) return [];
  if (folder.auth === 'runtime' && !runtimeHeaders) {
    await logDiag(diagFile, `[${folder.path}] auth_error: Invalid runtime authentication header configuration`);
    return blocked(matchingSpecs, 'Invalid runtime authentication header configuration');
  }
  let requests;
  try {
    requests = await Promise.all(Object.entries(folder.requests).map(async ([name, spec]) => {
      try {
        return {
          ...spec,
          file: name,
          ...parseRequest(parser, await privateInput(ticket, `${folder.path}/${name}`, 256 * 1024), spec.expectAuthRejection, { redact }),
        };
      } catch (error) {
        await logDiag(diagFile, `[${folder.path}/${name}] parse_error: ${error?.message || 'invalid Bruno request'}`);
        throw error;
      }
    }));
    if (new Set(requests.map(({ sequence }) => sequence)).size !== requests.length) {
      await logDiag(diagFile, `[${folder.path}] sequence_error: duplicate seq values`);
      throw new Error('duplicate seq values');
    }
    requests.sort((a, b) => a.sequence - b.sequence);
  } catch (error) {
    const msg = redact
      ? 'Invalid or missing Bruno request, assertion, or sequence'
      : `Invalid or missing Bruno request, assertion, or sequence: ${error?.message || 'unknown error'}`;
    return blocked(matchingSpecs, msg);
  }
  const rows = [];
  const state = new Map(globals);
  for (const [index, request] of requests.entries()) {
    const selected = !selectedAcs || (request.ac && selectedAcs.has(request.ac));
    const neededForChain = !request.ac || request.captures.length > 0;
    if (!selected && !neededForChain) continue;
    let status;
    let observed;
    try {
      const authHeaders = folder.auth === 'runtime' ? runtimeHeaders[request.originKey] : undefined;
      if (folder.auth === 'runtime' && (!authHeaders || !Object.keys(authHeaders).length)) {
        [status, observed] = ['blocked', 'Runtime authentication headers missing for the selected origin'];
        await logDiag(diagFile, `[${folder.path}/${request.file}] auth_missing: origin=${request.originKey}`);
      } else {
        const vars = new Map([...state, ...await csvVars(request.csv, csvDir)]);
        const prepared = prepare(request, origins, vars, authHeaders);
        const response = await exchange(prepared.url, { ...prepared, redact });
        const assessment = assessResponse(request, response, prepared.assertions, { redact });
        status = assessment.status;
        observed = assessment.observed;
        let diagDetail = assessment.diagDetail;
        const missingCaptures = [];
        for (const { name, value } of request.captures) {
          state.delete(name);
          if (status === 'pass') {
            const captured = responseValue(response, value);
            if (['string', 'number', 'boolean'].includes(typeof captured)) {
              state.set(name, captured);
            } else {
              missingCaptures.push({ name, value });
            }
          }
        }
        if (request.role === 'prerequisite' && missingCaptures.length > 0) {
          status = 'blocked';
          const names = missingCaptures.map(c => `${c.name} (${c.value})`).join(', ');
          diagDetail = `${diagDetail}; missing prerequisite capture(s): ${names}`;
          if (!redact) observed = `${observed}; missing prerequisite capture(s): ${names}`;
        }
        if (status !== 'pass') {
          await logDiag(diagFile, `[${folder.path}/${request.file}] ${status}: ${diagDetail}`);
        } else if (debug) {
          const contentType = response.headers?.['content-type'] ?? 'unknown';
          const headersText = formatHeaders(response.headers, redact);
          await logDiag(diagFile, `[${folder.path}/${request.file}] pass: HTTP ${response.status} (${contentType}) headers=${headersText} body=${bodySnippet(response)}`);
        }
      }
    } catch (error) {
      status = 'blocked';
      const isRedirect = error?.code === 'UNSAFE_REDIRECT' || error?.message === 'Unsafe redirect';
      const detail = isRedirect ? error.message : (error?.code || error?.message || 'unknown_error');
      await logDiag(diagFile, `[${folder.path}/${request.file}] request_error: ${detail}`);
      if (redact) {
        observed = isRedirect
          ? 'Cross-origin or invalid redirect refused'
          : 'Request could not exercise the checks: missing input or usable local response';
      } else {
        observed = isRedirect
          ? `Cross-origin or invalid redirect refused (${error.message})`
          : `Request error: ${error?.message || error?.code || 'unknown_error'}`;
      }
    }
    if (status !== 'pass') for (const { name } of request.captures) state.delete(name);
    if (request.ac) {
      if (selected) rows.push({ ac: request.ac, status, observed: labelObservation(request.label, observed, privateValues, redact) });
    } else if (status !== 'pass') {
      const remaining = requests.slice(index + 1).filter(req => !selectedAcs || (req.ac && selectedAcs.has(req.ac)));
      rows.push(...blocked(remaining, `Folder prerequisite at sequence ${request.sequence} did not hold`));
      break;
    }
  }
  return rows;
}

async function run(ticket, manifest, env, diagFile) {
  const redact = env.PROOF_REDACT === '1';
  const debug = env.PROOF_DEBUG === '1';
  const selectedAcs = env.PROOF_ACS ? new Set(env.PROOF_ACS.split(',').filter(Boolean)) : null;
  const specs = manifest.folders.flatMap(folder => Object.values(folder.requests))
    .filter(spec => !selectedAcs || (spec.ac && selectedAcs.has(spec.ac)));
  if (selectedAcs && !specs.length) return [];
  let parser;
  try {
    parser = loadBrunoParser();
  } catch (error) {
    return blocked(specs, error?.message || 'Pinned Bruno parser not installed: run npm --prefix api ci from the harness root');
  }
  const origins = {};
  const globals = new Map([['runId', randomUUID()]]);
  for (const [key, value] of Object.entries(env)) {
    if (proofUrlKey.test(key)) {
      try { origins[key] = localOrigin(value); } catch {
        return blocked(specs, 'Invalid runtime origin; expected a loopback HTTP(S) origin');
      }
    } else if (['PROOF_SIDE', 'PROOF_TICKET', 'PROOF_PERSONA', 'PROOF_TARGET_NAME'].includes(key) || (proofContextKey.test(key) && !key.endsWith('_URL'))) {
      globals.set(key, value);
    }
  }
  if (!Object.keys(origins).length) return blocked(specs, 'Missing runtime origin');
  let runtimeHeaders;
  try { runtimeHeaders = readAuthHeaders(env.PROOF_API_HEADERS, origins); } catch { /* authenticated folders will block */ }
  const privateValues = [...globals.values(), ...Object.values(runtimeHeaders ?? {}).flatMap(Object.values)]
    .filter(Boolean).map(value => value.toLowerCase());
  const config = { origins, globals, runtimeHeaders, privateValues, csvDir: env.PROOF_CSV_DIR, selectedAcs, diagFile, redact, debug };
  const rows = [];
  for (const folder of manifest.folders) rows.push(...await runFolder(ticket, folder, parser, config));
  return rows;
}

async function main() {
  const [, , ticketArg, ...extra] = process.argv;
  const env = process.env;
  if (extra.length || !ticketArg || !isAbsolute(ticketArg) || !env.PROOF_RESULTS || !isAbsolute(env.PROOF_RESULTS)) {
    throw new Error('Missing or invalid ticket or PROOF_RESULTS path');
  }
  const realRunDir = env.PROOF_RUN_DIR !== undefined ? await realpath(env.PROOF_RUN_DIR) : null;
  if (env.PROOF_RUN_DIR !== undefined && (!isAbsolute(env.PROOF_RUN_DIR) ||
      escapes(realRunDir, await realpath(dirname(env.PROOF_RESULTS))))) throw new Error('PROOF_RESULTS escapes PROOF_RUN_DIR');
  let diagFile;
  if (env.PROOF_DIAGNOSTICS_DIR && isAbsolute(env.PROOF_DIAGNOSTICS_DIR)) {
    const realDiag = await realpath(env.PROOF_DIAGNOSTICS_DIR).catch(() => null);
    if (realDiag && (!realRunDir || !escapes(realRunDir, realDiag))) diagFile = join(realDiag, 'api.log');
  }
  const ticket = await realpath(ticketArg);
  const manifest = await loadManifest(ticket);
  const out = await open(env.PROOF_RESULTS, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND |
    constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const info = await out.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid PROOF_RESULTS file');
    const rows = await run(ticket, manifest, env, diagFile);
    await out.writeFile(rows.map(row => `${JSON.stringify(row)}\n`).join(''));
  } finally {
    await out.close();
  }
}

try {
  await main();
} catch (error) {
  if (process.env.PROOF_REDACT === '1') {
    console.error('API proof could not start or write evidence; check the absolute ticket path, proof.json, and private PROOF_RESULTS path.');
  } else {
    console.error(`API proof failed: ${error?.message || error}`);
  }
  process.exitCode = 1;
}
