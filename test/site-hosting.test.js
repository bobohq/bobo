// The hosted site: the headers Cloudflare sends carry the same content
// security policy the page is built with, and the hosting configuration
// serves only the built site at the real address.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const site = path.resolve(import.meta.dirname, '..', 'site');
const read = (file) => readFileSync(path.join(site, file), 'utf8');

/** The directives listed in vite.config.ts, as written there. */
const builtPolicy = () => {
  const list = /CONTENT_SECURITY_POLICY = \[([\s\S]*?)\]/.exec(read('vite.config.ts'))?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
};

const headerLines = () =>
  read('public/_headers')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

describe('site hosting: response headers', () => {
  const policy = headerLines().find((line) => line.startsWith('Content-Security-Policy:')) ?? '';
  const sent = policy
    .slice('Content-Security-Policy:'.length)
    .split(';')
    .map((directive) => directive.trim());

  it('sends the policy the page is built with, and nothing looser', () => {
    const built = builtPolicy();
    expect(built.length).toBeGreaterThan(4);
    expect(sent).toEqual([...built, "frame-ancestors 'none'"]);
  });

  it('allows nothing from another origin, nothing inline and no eval', () => {
    expect(policy).not.toMatch(/https?:|\*|unsafe-inline|unsafe-eval|data:|blob:/);
  });

  it('applies the security headers to every path', () => {
    const lines = headerLines();
    expect(lines[0]).toBe('/*');
    const first = lines.slice(1, lines.indexOf('/assets/*'));
    for (const name of [
      'Content-Security-Policy',
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
      'Strict-Transport-Security',
    ]) {
      expect(first.some((line) => line.startsWith(`${name}:`)), name).toBe(true);
    }
  });
});

describe('site hosting: configuration', () => {
  // The file is JSON with comments. Each comment is a whole line.
  const config = JSON.parse(
    read('wrangler.jsonc')
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n'),
  );

  it('serves only the built site, with no code of its own', () => {
    expect(config.assets).toEqual({ directory: './dist', not_found_handling: '404-page' });
    expect(config.main).toBeUndefined();
  });

  it('answers only at the real address', () => {
    expect(config.routes).toEqual([{ pattern: 'bobo.fyi', custom_domain: true }]);
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
  });

  it('holds no secret and no account id', () => {
    expect(Object.keys(config).sort()).toEqual(
      ['$schema', 'assets', 'compatibility_date', 'name', 'preview_urls', 'routes', 'workers_dev'].sort(),
    );
  });
});
