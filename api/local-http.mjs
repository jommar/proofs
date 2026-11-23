import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { loopbackAddress, targetMode } from '../lib/origins.mjs';

const maxBytes = 2 * 1024 * 1024;
const jsonDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Local runs connect directly to loopback, without DNS/proxy discovery; preserve Host and TLS SNI.
// Target runs (--url) use normal DNS and verified TLS, and only for the origins the operator named.
export async function exchange(url, { method = 'GET', headers = {}, body, redact = false } = {}) {
  const target = targetMode();
  const address = loopbackAddress(url.hostname);
  if ((!address && !target) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Unsafe request');
  }
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.request(url, {
      method,
      headers: body === undefined ? headers : { ...headers, 'content-length': Buffer.byteLength(body) },
      agent: false,
      ...(address && !target ? {
        family: isIP(address),
        autoSelectFamily: false,
        lookup: (_host, _opts, done) => done(null, address, isIP(address)),
      } : {}),
      rejectUnauthorized: process.env.PROOF_INSECURE_TLS !== '1',
      signal: AbortSignal.timeout(10_000),
    }, (response) => {
      const { statusCode: status, headers } = response;
      if (status >= 300 && status < 400 && headers.location) {
        let safe = false;
        try {
          const target = new URL(headers.location, url);
          safe = target.origin === url.origin && !target.username && !target.password;
        } catch { /* invalid redirect URL */ }
        if (!safe) {
          const error = new Error(redact ? 'Unsafe redirect' : `Unsafe redirect to ${headers.location}`);
          error.code = 'UNSAFE_REDIRECT';
          reject(error);
          response.destroy();
          return;
        }
      }
      const chunks = [];
      let size = 0;
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Incomplete response')));
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new Error('Response too large'));
          response.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      response.on('end', () => {
        const bytes = Buffer.concat(chunks);
        let body;
        let json = false;
        const type = headers['content-type']?.split(';', 1)[0].trim();
        if (/^application\/(?:json|[\w.+-]+\+json)$/i.test(type)) {
          try { body = JSON.parse(jsonDecoder.decode(bytes)); json = true; } catch { /* unusable as JSON */ }
        }
        // Preserve the text representation for explicit whole-body text checks only.
        resolve({ status, headers, body: json ? body : bytes.toString('utf8'), json });
      });
    });
    request.on('error', reject);
    request.on('upgrade', (_response, socket) => {
      socket.destroy();
      reject(new Error('Upgrade is not supported'));
    });
    request.end(body);
  });
}
