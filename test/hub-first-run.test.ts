// The first-run page (src/hub/first-run.ts): how an owner with only a phone
// starts. What must hold: it exists only while setup does; it takes the
// setup token only in a form from the hub's own page, limited before the
// token is looked at; it never shows the token back or puts it in an
// address; a wrong token gets the same words whatever was wrong; and once a
// passkey exists, it adds no other.

import { describe, expect, it } from 'vitest';

import { FIRST_RUN_PATH } from '../src/hub/first-run';
import { createHub, OWNER_PATH } from '../src/hub/index';
import type { RateLimits } from '../src/hub/rate';
import { DEFAULT_RATE_LIMITS } from '../src/hub/rate';
import { createSetup } from '../src/hub/setup';
import { MemoryStore } from '../src/store/index';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'https://hub.test';
const TOKEN = 'owner-setup-token-0123456789abcdef-0123456789';
const NOW = Date.parse('2026-12-18T10:00:00.000Z');
const NOT_ACCEPTED = 'That did not work. Check the setup token and try again.';

/** The setup routes and the hub on one store, as the Workers entry mounts them. */
function world(given: { token?: string | undefined; rateLimits?: RateLimits; address?: string } = {}) {
  const store = new MemoryStore();
  const clock = { now: NOW };
  const now = (): Date => new Date(clock.now);
  const setup = createSetup({
    store,
    token: 'token' in given ? given.token : TOKEN,
    readRules: () => undefined,
    writeRules: () => undefined,
    now,
    ...(given.rateLimits === undefined ? {} : { rateLimits: given.rateLimits }),
    clientAddress: () => given.address ?? '203.0.113.7',
  });
  const hub = createHub({ store, loadRules: () => ({}), now });
  const fetch = (path: string, init: RequestInit = {}) => {
    const request = new Request(`${ORIGIN}${path}`, init);
    return path.startsWith('/setup') ? setup.fetch(request) : hub.fetch(request);
  };
  const start = (
    token: string | undefined,
    options: { origin?: string | null; type?: string; body?: string } = {},
  ) => {
    const headers = new Headers({ 'content-type': options.type ?? 'application/x-www-form-urlencoded' });
    if (options.origin !== null) headers.set('origin', options.origin ?? ORIGIN);
    const body = options.body ?? new URLSearchParams(token === undefined ? {} : { token }).toString();
    return fetch(FIRST_RUN_PATH, { method: 'POST', headers, body });
  };
  /** Adds a passkey through an enrollment link, as the phone would. */
  const enroll = async (path: string): Promise<Response> => {
    const passkey = await softPasskey('hub.test');
    const post = (to: string, body: unknown) =>
      fetch(to, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const offered = await post(`${path}/options`, {});
    // A link that was used or ran out offers no prompt.
    if (offered.status !== 200) return offered;
    const asked = (await offered.json()) as {
      options: { challenge: string; rp: { id?: string } };
    };
    return post(path, { credential: await passkey.register(asked.options, ORIGIN) });
  };
  return { store, clock, fetch, start, enroll };
}

describe('the first-run page', () => {
  it('exists only while setup does', async () => {
    for (const token of [undefined, 'short-token']) {
      const { fetch, start } = world({ token });
      expect((await fetch(FIRST_RUN_PATH)).status, String(token)).toBe(404);
      expect((await start(TOKEN)).status, String(token)).toBe(404);
    }
  });

  it('asks for the token in one field, with no script, kept by no cache', async () => {
    const { fetch } = world();
    const response = await fetch(FIRST_RUN_PATH);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
    const html = await response.text();
    expect(html).toContain(`<form method="post" action="${FIRST_RUN_PATH}">`);
    expect(html).toContain('<input type="password" id="token" name="token"');
    expect(html).toContain('32 or more characters');
    // Short, so that the keyboard of a phone leaves the button in sight.
    const above = html.slice(html.indexOf('</h1>'), html.indexOf('<input')).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    expect(above.length).toBeLessThanOrEqual(180);
    expect(html).not.toContain('<script');
  });

  it('sends the right token on to add a passkey, and never shows or places the token', async () => {
    const { start, fetch, enroll } = world();
    const response = await start(TOKEN);
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const location = response.headers.get('location') ?? '';
    expect(location).toMatch(new RegExp(`^${OWNER_PATH}/enroll/[A-Za-z0-9_-]{20,}$`));
    expect(location).not.toContain(TOKEN);
    expect(await response.text()).not.toContain(TOKEN);
    // The link is a real one: the phone adds its passkey through it, once.
    expect((await fetch(location)).status).toBe(200);
    const added = await enroll(location);
    expect(added.status).toBe(200);
    expect(added.headers.get('set-cookie')).toContain('__Host-bobo-owner=');
    expect((await enroll(location)).status).not.toBe(200);
  });

  it('adds no other passkey once one exists', async () => {
    const { start, enroll } = world();
    const location = (await start(TOKEN)).headers.get('location') ?? '';
    expect((await enroll(location)).status).toBe(200);
    const again = await start(TOKEN);
    expect(again.status).toBe(409);
    expect(again.headers.get('location')).toBeNull();
    const html = await again.text();
    expect(html).toContain('<h1>This hub already has its owner</h1>');
    expect(html).toContain(`href="${OWNER_PATH}/sign-in"`);
    // A wrong token learns nothing about it: the same words as on a new hub.
    const wrong = await start(`${TOKEN}x`);
    expect(wrong.status).toBe(403);
    expect(await wrong.text()).toContain(NOT_ACCEPTED);
  });

  it('gives a wrong token the same words, whatever was wrong with it', async () => {
    const { start } = world();
    const tries: (string | undefined)[] = [
      undefined,
      '',
      'short',
      `${TOKEN}x`,
      TOKEN.toUpperCase(),
      ` ${TOKEN}`,
      'x'.repeat(1025),
    ];
    for (const token of tries) {
      const response = await start(token);
      expect(response.status, JSON.stringify(token)).toBe(403);
      expect(response.headers.get('location')).toBeNull();
      const html = await response.text();
      expect(html).toContain(NOT_ACCEPTED);
      if (token !== undefined && token.length > 0) expect(html).not.toContain(token);
      // Said in the title too, and tied to the field, for whoever hears the page.
      expect(html).toContain('<title>Not accepted: Set up bobo</title>');
      expect(html).toContain('<p class="warn" id="problem">');
      expect(html).toContain('aria-invalid="true" aria-describedby="problem token-hint"');
    }
  });

  it('takes the token only as a form from the hub’s own page', async () => {
    const { start } = world();
    for (const origin of [null, 'null', 'https://evil.example', `${ORIGIN}.evil.example`, 'http://hub.test']) {
      const response = await start(TOKEN, { origin });
      expect(response.status, String(origin)).toBe(403);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).toContain('Open this page on the hub itself and try again.');
    }
    const json = await start(TOKEN, { type: 'application/json', body: JSON.stringify({ token: TOKEN }) });
    expect(json.status).toBe(403);
    const multipart = await start(TOKEN, { type: 'multipart/form-data; boundary=x' });
    expect(multipart.status).toBe(403);
    expect((await start(TOKEN, { body: `token=${'x'.repeat(5000)}` })).status).toBe(413);
  });

  it('limits tries before it looks at the token, even the right one', async () => {
    const rateLimits: RateLimits = {
      ...DEFAULT_RATE_LIMITS,
      openPerAddress: { name: 'open-address', max: 3, windowMs: 10 * 60 * 1000 },
    };
    const { start, clock } = world({ rateLimits });
    for (const wrong of ['a', 'b', 'c']) expect((await start(`${TOKEN}${wrong}`)).status).toBe(403);
    const limited = await start(TOKEN);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await limited.text()).toContain('Too many tries.');
    clock.now += 10 * 60 * 1000 + 1;
    expect((await start(TOKEN)).status).toBe(303);
  });

  it('leaves the other setup routes to the terminal, with the token in a header', async () => {
    const { fetch } = world();
    const fromPage = await fetch('/setup/owner-link', {
      method: 'POST',
      headers: { origin: ORIGIN, authorization: `Bearer ${TOKEN}` },
    });
    expect(fromPage.status).toBe(403);
    const inForm = await fetch('/setup/owner-link', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: TOKEN }).toString(),
    });
    expect(inForm.status).toBe(401);
  });
});