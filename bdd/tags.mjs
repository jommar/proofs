import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export const specFile = /\.spec\.(?:[cm]?js|[cm]?ts)$/;
export const acTag = /^@AC[1-9]\d*$/;
const acTagGlobal = /@AC[1-9]\d*(?!\d)/g;
const tagOptionPattern = /\btag\s*:\s*(?:(['"`])(@AC[1-9]\d*)\1|\[([^\]]*)\])/g;
const testCallPattern = /\btest(?:\.(?:only|skip|fixme|fail))*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*(?:,\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*)?,/g;

export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/.*$/gm, '$1');
}

function tagsFromOptionBlock(block) {
  const tags = [];
  for (const match of block.matchAll(tagOptionPattern)) {
    if (match[2]) {
      tags.push(match[2]);
    } else if (match[3]) {
      for (const item of match[3].matchAll(/(['"`])(@AC[1-9]\d*)\1/g)) tags.push(item[2]);
    }
  }
  return tags;
}

export function parsedTags(source) {
  const clean = stripComments(source);
  const tags = tagsFromOptionBlock(clean);
  for (const match of clean.matchAll(/\btest(?:\.(?:describe|only|skip|fixme|fail))*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
    for (const token of match[2].match(acTagGlobal) ?? []) tags.push(token);
  }
  return tags;
}

function findMultiAcTests(source) {
  const clean = stripComments(source);
  const found = [];
  for (const match of clean.matchAll(testCallPattern)) {
    const titleTags = match[2].match(acTagGlobal) ?? [];
    const optionTags = match[3] ? tagsFromOptionBlock(match[3]) : [];
    const distinct = [...new Set([...titleTags, ...optionTags].filter(tag => acTag.test(tag)).map(tag => tag.slice(1)))];
    if (distinct.length > 1) found.push(distinct);
  }
  return found;
}

async function listSpecFiles(rootDir) {
  const files = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && specFile.test(entry.name)) {
        files.push(fullPath);
      }
    }
  }
  await walk(rootDir);
  return files;
}

export async function discoverBddTags(bddDir, { acIds } = {}) {
  const known = acIds ? new Set(acIds) : null;
  const fullPaths = await listSpecFiles(bddDir);
  const files = [];
  const acs = new Set();
  const unknownTags = [];
  const multiAcTests = [];
  const problems = [];
  const warnings = [];

  for (const fullPath of fullPaths) {
    const rel = relative(bddDir, fullPath).split(sep).join('/');
    files.push(rel);
    const source = await readFile(fullPath, 'utf8');
    const seenUnknown = new Set();

    for (const tag of parsedTags(source)) {
      if (!acTag.test(tag)) continue;
      const ac = tag.slice(1);
      acs.add(ac);
      if (known && !known.has(ac) && !seenUnknown.has(ac)) {
        seenUnknown.add(ac);
        unknownTags.push({ file: rel, tag, ac });
        problems.push(`bdd/${rel}: unknown tag ${tag} is not in manifest.acs`);
      }
    }

    for (const group of findMultiAcTests(source)) {
      multiAcTests.push({ file: rel, acs: group });
      problems.push(`bdd/${rel}: test carries multiple @AC tags (${group.map(id => `@${id}`).join(', ')})`);
    }
  }

  return { files, acs, unknownTags, multiAcTests, problems, warnings };
}

export async function taggedCriteria(dir) {
  const { acs } = await discoverBddTags(dir);
  return acs;
}
