import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test as base } from '@playwright/test';
import { proofUrlKey } from '../lib/origins.mjs';
import { proxyFailureHeader } from './loopback.mjs';
import { safeFacts, safeReason } from './reporter.mjs';

const allowed = new Set(Object.entries(process.env).filter(([key]) => proofUrlKey.test(key)).map(([, origin]) => origin));

// One screenshot per AC by default; further ones get -2, -3, ... Written only into the adapter's private
// diagnostics; the runner decides afterwards whether the target's publicScreenshots rule lets them sit beside report.md.
function screenshotPath(info) {
  const dir = process.env.PROOF_SCREENSHOTS_DIR;
  const ac = info.tags.find(tag => /^@AC[1-9]\d*$/.test(tag))?.slice(1);
  if (!dir || !ac) return null;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  info.proofShots = (info.proofShots ?? 0) + 1;
  return join(dir, `${ac}${info.proofShots > 1 ? `-${info.proofShots}` : ''}.png`);
}

function record(info, status, observed) {
  info.annotations.push({ type: 'proof-evidence', description: JSON.stringify({ status, observed }) });
}

export { expect };
export const test = base.extend({
  _localNavigation: [async ({ context }, use, info) => {
    const checkOrigin = (request, location) => {
      try {
        const url = new URL(location, request.url());
        if (allowed.has(url.origin) || url.href === 'about:blank') return true;
      } catch { /* invalid redirect target */ }
      record(info, 'blocked', { reason: 'non_local_navigation' });
      return false;
    };
    const blockTransport = () => record(info, 'blocked', { reason: 'navigation_transport_failure' });
    context.on('requestfailed', request => {
      if (!request.isNavigationRequest() || !checkOrigin(request, request.url())) return;
      const error = request.failure()?.errorText;
      // Downloads/superseded navigations can abort; an actual HTTP error is still an app response.
      if (error && error !== 'net::ERR_ABORTED' && error !== 'net::ERR_HTTP_RESPONSE_CODE_FAILURE') blockTransport();
    });
    context.on('response', response => {
      const request = response.request();
      if (!request.isNavigationRequest()) return;
      const status = response.status();
      const headers = response.headers();
      if (status >= 300 && status < 400 && headers.location) checkOrigin(request, headers.location);
      if (status === 502 && response.url().startsWith('http:') && headers[proxyFailureHeader] === '1') {
        // The proxy strips this header from forwarded HTTP and cannot inspect tunneled HTTPS.
        blockTransport();
      }
    });
    await use();
    // No screenshot taken by the check: keep the final viewport of the page it used, if any.
    const page = context.pages().find(candidate => !candidate.isClosed());
    if (page && !info.proofShots && info.status !== 'skipped') {
      const path = screenshotPath(info);
      // Let a reload or redirect the check started settle first, so the shot is not a loading screen.
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      if (path) await page.screenshot({ path, timeout: 5000 }).catch(() => {});
    }
  }, { auto: true }],
  proof: async ({ context }, use, info) => {
    const proof = {
      check(condition, facts) {
        if (typeof condition !== 'boolean' || !safeFacts(facts)) {
          throw new Error('Invalid proof observation');
        }
        const observed = facts && typeof facts === 'object' && !Array.isArray(facts) ? { ...facts } : facts;
        record(info, condition ? 'pass' : 'fail', observed);
        if (!condition) throw new Error('Proof condition did not hold');
      },
      block(reason) {
        record(info, 'blocked', { reason: safeReason(reason) });
        info.skip(true);
      },
      // Screenshot of what the AC is about: a locator (or page), with locators to black out (names, emails...).
      async screenshot(target, { mask = [] } = {}) {
        const path = screenshotPath(info);
        if (!path) return;
        const subject = target ?? context.pages().find(candidate => !candidate.isClosed());
        if (subject) await subject.screenshot({ path, mask, timeout: 5000 }).catch(() => {});
      },
      async fetch(url, options = {}) {
        let target;
        try { target = new URL(url); } catch { proof.block('invalid_request_origin'); }
        if (!allowed.has(target.origin) || target.username || target.password) proof.block('invalid_request_origin');
        const response = await context.request.fetch(target.href, { ...options, maxRedirects: 0 });
        if (response.status() >= 300 && response.status() < 400 && response.headers().location) {
          let redirect;
          try { redirect = new URL(response.headers().location, target); } catch { proof.block('invalid_request_origin'); }
          if (!allowed.has(redirect.origin) || redirect.username || redirect.password) proof.block('invalid_request_origin');
        }
        return response;
      },
    };
    await use(proof);
  },
});
