import { readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseRequest } from './bruno.mjs';

const namePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (item, allowed) => object(item) && Object.keys(item).every(key => allowed.includes(key));

export function escapes(root, path) {
  const rel = relative(root, path);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

export async function privateInput(root, name, limit) {
  const file = await realpath(resolve(root, name));
  if (escapes(root, file)) throw new Error('Invalid input path');
  const info = await stat(file);
  if (!info.isFile() || info.size > limit) throw new Error('Invalid input file');
  return readFile(file, 'utf8');
}

export async function loadManifest(folder, manifestPath = 'proof.json') {
  const raw = await privateInput(folder, manifestPath, 128 * 1024);
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    throw new Error(`proof.json: invalid JSON (${error.message})`);
  }
  if (!fields(manifest, ['folders']) || !Array.isArray(manifest.folders) || !manifest.folders.length) {
    throw new Error('proof.json: must contain a non-empty "folders" array');
  }
  const folderPaths = new Set();
  for (const entry of manifest.folders) {
    if (!fields(entry, ['path', 'auth', 'requests'])) {
      throw new Error(`proof.json: folder "${entry?.path ?? '(unnamed)'}" has unsupported fields`);
    }
    if (typeof entry.path !== 'string' || !entry.path.split('/').every(name => namePattern.test(name))) {
      throw new Error(`proof.json: invalid folder path "${entry.path}"`);
    }
    if (folderPaths.has(entry.path)) {
      throw new Error(`proof.json: duplicate folder path "${entry.path}"`);
    }
    if (!['none', 'runtime'].includes(entry.auth)) {
      throw new Error(`proof.json: folder "${entry.path}" auth must be "none" or "runtime"`);
    }
    if (!object(entry.requests) || !Object.keys(entry.requests).length) {
      throw new Error(`proof.json: folder "${entry.path}" must declare at least one request`);
    }
    folderPaths.add(entry.path);
    for (const [file, spec] of Object.entries(entry.requests)) {
      if (!namePattern.test(file) || !file.endsWith('.bru')) {
        throw new Error(`proof.json: folder "${entry.path}" request "${file}" must be a valid .bru filename`);
      }
      if (!fields(spec, ['ac', 'role', 'csv', 'expectAuthRejection'])) {
        throw new Error(`proof.json: ${entry.path}/${file} has unsupported fields`);
      }
      const validSpec = spec.role === 'prerequisite'
        ? spec.ac === undefined
        : spec.role === undefined && typeof spec.ac === 'string' && /^AC[1-9]\d*$/.test(spec.ac);
      if (!validSpec) {
        throw new Error(`proof.json: ${entry.path}/${file} must declare a valid "ac" or role "prerequisite"`);
      }
      if (spec.expectAuthRejection !== undefined && (spec.expectAuthRejection !== true || !spec.ac)) {
        throw new Error(`proof.json: ${entry.path}/${file} expectAuthRejection must be true and paired with an "ac"`);
      }
      if (spec.csv !== undefined && (!fields(spec.csv, ['file', 'case']) || typeof spec.csv.file !== 'string' ||
          !namePattern.test(spec.csv.file) || !spec.csv.file.endsWith('.csv') || typeof spec.csv.case !== 'string' || !spec.csv.case)) {
        throw new Error(`proof.json: ${entry.path}/${file} has invalid csv specification`);
      }
    }
    if (!Object.values(entry.requests).some(spec => spec.ac)) {
      throw new Error(`proof.json: folder "${entry.path}" must contain at least one request with an "ac"`);
    }
  }
  return manifest;
}

export function loadBrunoParser() {
  const require = createRequire(import.meta.url);
  try {
    const expectedVersion = require('./package.json').dependencies?.['@usebruno/lang'];
    if (!expectedVersion || require('@usebruno/lang/package.json').version !== expectedVersion) {
      throw new Error('version mismatch');
    }
    return require('@usebruno/lang').bruToJsonV2;
  } catch {
    throw new Error('Pinned Bruno parser not installed: run npm --prefix api ci from the harness root');
  }
}

export async function validateApiChecks(apiDir, { acIds, activeAcs = null, urlMode = false, operatorEnv = {}, redact = false } = {}) {
  const acs = new Set();
  const problems = [];
  const warnings = [];
  let root;
  try {
    root = await realpath(apiDir);
  } catch {
    problems.push('API check directory does not exist');
    return { acs, problems, warnings };
  }

  let manifest;
  try {
    manifest = await loadManifest(root);
  } catch (error) {
    problems.push(error?.code === 'ENOENT' ? 'proof.json is missing' : (error?.message || 'Invalid proof.json'));
    return { acs, problems, warnings };
  }

  let parser;
  try {
    parser = loadBrunoParser();
  } catch (error) {
    problems.push(error?.message || 'Pinned Bruno parser not installed');
    return { acs, problems, warnings };
  }

  const knownAcs = acIds ? (acIds instanceof Set ? acIds : new Set(acIds)) : null;
  const active = activeAcs ? (activeAcs instanceof Set ? activeAcs : new Set(activeAcs)) : null;
  for (const folder of manifest.folders) {
    const folderActive = !active || Object.values(folder.requests).some(spec => spec.ac && active.has(spec.ac));
    if (folderActive && folder.auth === 'runtime' && urlMode && !operatorEnv?.PROOF_API_HEADERS?.trim()) {
      problems.push(`Folder "${folder.path}" uses auth: "runtime" in --url mode, but PROOF_API_HEADERS is not set`);
    }
    const seenSeq = new Map();
    for (const [file, spec] of Object.entries(folder.requests)) {
      if (spec.ac) {
        acs.add(spec.ac);
        if (knownAcs && !knownAcs.has(spec.ac)) {
          problems.push(`${folder.path}/${file}: references unknown AC "${spec.ac}" not listed in manifest.json`);
        }
      }
      try {
        const source = await privateInput(root, `${folder.path}/${file}`, 256 * 1024);
        const parsed = parseRequest(parser, source, spec.expectAuthRejection, { redact });
        if (seenSeq.has(parsed.sequence)) {
          problems.push(`${folder.path}/${file}: duplicate meta.seq ${parsed.sequence} (already used by ${seenSeq.get(parsed.sequence)})`);
        } else {
          seenSeq.set(parsed.sequence, file);
        }
      } catch (error) {
        const detail = error?.code === 'ENOENT' ? 'file not found' : (error?.message || 'invalid Bruno request');
        problems.push(`${folder.path}/${file}: ${detail}`);
      }
    }
  }

  return { acs, problems, warnings };
}
