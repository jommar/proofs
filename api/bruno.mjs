import { proofUrlKey } from '../lib/origins.mjs';

const allowedFields = new Set(['meta', 'http', 'headers', 'params', 'body', 'assertions', 'vars', 'docs']);
const verbs = new Set(['get', 'head', 'options', 'post', 'put', 'patch', 'delete']);
const template = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;
const responsePath = /^res\.(?:status|body(?:\.[A-Za-z0-9_$-]+|\[\d+\])*|headers\.[A-Za-z0-9_-]+)$/;
const headerName = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/;
const transportHeaders = /^(?:host|content-length|connection|transfer-encoding|upgrade|expect|trailer|te|keep-alive|proxy-.*)$/;
const authHeaders = /^(?:authorization|cookie)$/;
export const sensitiveCaptureHeaders = /^(?:set-cookie|authorization|cookie|proxy-authorization|www-authenticate)$/;
const MAX_REGEX_LENGTH = 256;

function parseAssertion({ name, value }) {
  if (!responsePath.test(name)) throw new Error('Unsupported assertion subject');
  const [, operator, operand] = /^(\w+)(?:\s+(.+))?$/.exec(value) ?? [];
  if (['isDefined', 'isUndefined', 'isNull'].includes(operator) && operand === undefined) {
    return { name, operator };
  }
  if (!['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'length', 'contains', 'matches'].includes(operator) || operand === undefined) {
    throw new Error('Unsupported assertion');
  }
  let expected;
  try { expected = JSON.parse(operand); } catch { expected = operand; }
  if (expected !== null && typeof expected === 'object') throw new Error('Unsupported assertion operand');
  if (operator === 'matches') {
    if (typeof expected !== 'string' || !expected.length || expected.length > MAX_REGEX_LENGTH) throw new Error('Unsupported regex operand');
    if (!template.test(expected)) {
      try { new RegExp(expected); } catch { throw new Error('Invalid regex operand'); }
    }
    template.lastIndex = 0;
  }
  return { name, operator, expected };
}

export function parseRequest(parse, source, expectAuthRejection = false, { redact = false } = {}) {
  const bru = parse(source);
  if (Object.keys(bru).some(key => !allowedFields.has(key)) || Object.keys(bru.vars ?? {}).some(key => key !== 'res')) {
    throw new Error('Only declarative Bruno request blocks are supported');
  }
  const sequence = Number(bru.meta?.seq);
  const { method, url, body: bodyType, auth } = bru.http ?? {};
  if (bru.meta?.type !== 'http' || !bru.meta.name || !/^[1-9]\d*$/.test(bru.meta.seq) || !Number.isSafeInteger(sequence) ||
      !verbs.has(method) || !['none', 'json', 'text'].includes(bodyType) || auth !== 'none') {
    throw new Error('Unsupported HTTP request metadata');
  }
  const [, originKey, path] = /^\{\{(\w+)\}\}(\/(?!\/)[^#\\\s]*)$/.exec(url) ?? [];
  if (!originKey || !proofUrlKey.test(originKey)) throw new Error('Use a runtime URL origin followed by a path');

  const headers = new Map();
  for (const { name, value, enabled } of bru.headers ?? []) {
    if (!enabled) continue;
    const key = name.toLowerCase();
    if (!headerName.test(key) || transportHeaders.test(key) || (redact && authHeaders.test(key)) || headers.has(key)) {
      throw new Error('Unsupported request header');
    }
    headers.set(key, value);
  }
  const query = (bru.params ?? []).filter(({ enabled }) => enabled);
  if (query.some(({ type }) => type !== 'query')) throw new Error('Only query params are supported');

  if (Object.keys(bru.body ?? {}).length !== (bodyType === 'none' ? 0 : 1)) throw new Error('Invalid body block');
  const content = bru.body?.[bodyType];
  if (bodyType !== 'none' && (typeof content !== 'string' || ['get', 'head'].includes(method))) {
    throw new Error('Body does not match request declaration');
  }
  const body = bodyType === 'json' ? JSON.parse(content) : content;
  const assertions = (bru.assertions ?? []).filter(({ enabled }) => enabled).map(parseAssertion);
  if (!assertions.length) throw new Error('A proof needs an enabled assertion');

  const captures = (bru.vars?.res ?? []).filter(({ enabled }) => enabled);
  if (captures.some(({ name, value, local }) => {
    if (local || !/^[A-Za-z][\w]*$/.test(name) || name.startsWith('PROOF_') || name === 'runId' || !responsePath.test(value)) return true;
    if (value.startsWith('res.body.') || value.startsWith('res.body[')) return false;
    if (value.startsWith('res.headers.')) return redact ? sensitiveCaptureHeaders.test(value.slice(12).toLowerCase()) : false;
    return true;
  }) || new Set(captures.map(({ name }) => name)).size !== captures.length) {
    throw new Error('Unsupported response variable');
  }
  const first = assertions[0];
  const exactStatus = first.name === 'res.status' && first.operator === 'eq' && Number.isInteger(first.expected) &&
    first.expected >= 200 && first.expected <= 599 ? first.expected : undefined;
  const subjects = [...assertions.map(({ name }) => name), ...captures.map(({ value }) => value)];
  const needsBody = subjects.some(subject => subject.startsWith('res.body'));
  const needsObject = subjects.some(subject => subject.startsWith('res.body.'));
  const needsArray = subjects.some(subject => subject.startsWith('res.body['));
  if (needsObject && needsArray) throw new Error('Conflicting response body shapes');
  if (needsBody && exactStatus === undefined) throw new Error('Body checks require a first exact status assertion');
  if (expectAuthRejection && exactStatus !== 401 && exactStatus !== 403) throw new Error('Expected auth rejection requires a first exact 401 or 403 assertion');
  return {
    sequence, method: method.toUpperCase(), originKey, path, headers, query, bodyType, body, assertions, captures,
    bodyStatus: needsBody ? exactStatus : undefined,
    bodyShape: needsObject ? 'object' : needsArray ? 'array' : undefined,
    label: redact
      ? (/^[A-Za-z][A-Za-z -]{0,79}$/.test(bru.meta.name) ? bru.meta.name : undefined)
      : (/^[\x20-\x7e]+$/.test(bru.meta.name) ? bru.meta.name : undefined),
  };
}

function interpolate(value, vars, encode = v => v, preserveType = false) {
  if (/\{\{|\}\}/.test(value.replace(template, ''))) throw new Error('Invalid placeholder');
  const read = key => {
    if (!vars.has(key) || vars.get(key) === undefined) {
      throw new Error('Missing or unsupported variable');
    }
    return vars.get(key);
  };
  const exact = /^\{\{\s*([A-Za-z_][\w.]*)\s*\}\}$/.exec(value);
  if (preserveType && exact) return read(exact[1]);
  return value.replace(template, (_match, key) => encode(String(read(key))));
}

function interpolateJson(value, vars) {
  if (typeof value === 'string') return interpolate(value, vars, undefined, true);
  if (Array.isArray(value)) return value.map(item => interpolateJson(item, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, interpolateJson(item, vars)]));
  }
  return value;
}

export function prepare(request, origins, vars, authHeaders) {
  const origin = origins[request.originKey];
  if (!origin) throw new Error('Missing origin');
  const url = new URL(interpolate(request.path, vars, encodeURIComponent), origin);
  if (url.origin !== origin || url.username || url.password) throw new Error('Request changed its origin');
  for (const { name, value } of request.query) url.searchParams.append(name, interpolate(value, vars));
  const headers = { ...Object.fromEntries([...request.headers].map(([key, value]) => [key, interpolate(value, vars)])), ...authHeaders };
  let body;
  if (request.bodyType === 'json') {
    headers['content-type'] ??= 'application/json';
    body = JSON.stringify(interpolateJson(request.body, vars));
  } else if (request.bodyType === 'text') {
    headers['content-type'] ??= 'text/plain';
    body = interpolate(request.body, vars);
  }
  const assertions = request.assertions.map(assertion => ({
    ...assertion,
    expected: typeof assertion.expected === 'string' ? interpolate(assertion.expected, vars, undefined, true) : assertion.expected,
  }));
  return { url, method: request.method, headers, body, assertions };
}

export function responseValue(response, path) {
  const keys = path.slice(4).replace(/\[(\d+)\]/g, '.$1').split('.');
  if (keys[0] === 'headers') keys[1] = keys[1].toLowerCase();
  return keys.reduce((value, key) => value != null && Object.hasOwn(value, key) ? value[key] : undefined, response);
}

export function evaluateAssertion(response, { name, operator, expected }) {
  const actual = responseValue(response, name);
  let ok = false;
  switch (operator) {
    case 'isDefined': ok = actual !== undefined; break;
    case 'isUndefined': ok = actual === undefined; break;
    case 'isNull': ok = actual === null; break;
    case 'eq': ok = actual !== undefined && actual === expected; break;
    case 'neq': ok = actual !== undefined && actual !== expected; break;
    case 'gt': ok = typeof actual === 'number' && typeof expected === 'number' && Number.isFinite(actual) && Number.isFinite(expected) && actual > expected; break;
    case 'gte': ok = typeof actual === 'number' && typeof expected === 'number' && Number.isFinite(actual) && Number.isFinite(expected) && actual >= expected; break;
    case 'lt': ok = typeof actual === 'number' && typeof expected === 'number' && Number.isFinite(actual) && Number.isFinite(expected) && actual < expected; break;
    case 'lte': ok = typeof actual === 'number' && typeof expected === 'number' && Number.isFinite(actual) && Number.isFinite(expected) && actual <= expected; break;
    case 'length': ok = (Array.isArray(actual) || typeof actual === 'string') && actual.length === expected; break;
    case 'contains':
      ok = typeof actual === 'string'
        ? (typeof expected === 'string' && actual.includes(expected))
        : (Array.isArray(actual) && actual.includes(expected));
      break;
    case 'matches':
      if (typeof actual === 'string' && typeof expected === 'string' && expected.length > 0 && expected.length <= MAX_REGEX_LENGTH) {
        try { ok = new RegExp(expected).test(actual); } catch { ok = false; }
      }
      break;
  }
  return { ok, name, operator, expected, actual };
}

export function check(response, assertion) {
  return evaluateAssertion(response, assertion).ok;
}
