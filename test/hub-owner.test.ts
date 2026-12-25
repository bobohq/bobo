// The owner signs in with a passkey. These tests drive the hub as it is
// built, with a software passkey (test/helpers/passkey.ts) standing in for a
// phone's: it makes the same responses, and SimpleWebAuthn checks them.
//
// What must hold: a passkey is added only through a live one-time link; a
// session starts only from a passkey of this owner, made for this hub, that
// verified the user, answering a challenge the hub issued, once; every
// failure looks the same; and nothing the store keeps can sign anyone in.

import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { newEnrollLink, safeNext, SESSION_COOKIE } from '../src/hub/index';
import { CHALLENGE_MS, ENROLL_MS, isOwner, OWNER_PATH, SESSION_MS } from '../src/hub/owner';
import { OWNER_SCRIPT, OWNER_SCRIPT_HASH } from '../src/hub/owner-page';
import { createSetup } from '../src/hub/setup';
import { softPasskey, type SoftPasskey } from './helpers/passkey';
import { startHub } from './helpers/hub';

const ORIGIN = 'http://hub.test';
const RP = 'hub.test';
const START = Date.parse('2026-12-01T10:00:00.000Z');
const FAILED = { ok: false, error: 'That did not work. Try again, or ask your hub for a new link.' };

interface Options {
  origin?: string | null;
  type?: string;
  cookie?: string;
}

async function world() {
  const clock = { now: START };
  const hub = await startHub({ now: () => new Date(clock.now) });
  const request = (path: string, method = 'GET', body?: unknown, options: Options = {}) => {
    const headers = new Headers();
    // A browser names the page's origin on every POST, with a body or without.
    if (method !== 'GET' && options.origin !== null) headers.set('origin', options.origin ?? ORIGIN);
    if (body !== undefined) headers.set('content-type', options.type ?? 'application/json');
    if (options.cookie !== undefined) headers.set('cookie', `${SESSION_COOKIE}=${options.cookie}`);
    return hub.app.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      }),
    );
  };
  const post = async (path: string, body: unknown, options: Options = {}) => {
    const response = await request(path, 'POST', body, options);
    return { response, body: (await response.json()) as Record<string, unknown> };
  };
  const cookieOf = (response: Response): string | undefined =>
    /__Host-bobo-owner=([^;]*)/.exec(response.headers.get('set-cookie') ?? '')?.[1];

  /** Adds `passkey` through a new link and returns the session cookie it got. */
  const enroll = async (passkey: SoftPasskey, origin = ORIGIN) => {
    const link = await newEnrollLink(hub.store, new Date(clock.now));
    const asked = await post(`${link.path}/options`, {});
    const options = asked.body['options'] as { challenge: string; rp: { id?: string } };
    const done = await post(link.path, { credential: await passkey.register(options, origin) });
    return { link, done, cookie: cookieOf(done.response) };
  };

  const signIn = async (passkey: SoftPasskey, next?: string, origin = ORIGIN) => {
    const asked = await post(`${OWNER_PATH}/sign-in/options`, {});
    const options = asked.body['options'] as { challenge: string };
    const credential = await passkey.signIn(options, origin);
    const done = await post(`${OWNER_PATH}/sign-in`, { credential, next });
    return { credential, done, cookie: cookieOf(done.response) };
  };

  const signedIn = (cookie: string | undefined) =>
    isOwner(
      hub.store,
      new Request(ORIGIN, { headers: cookie === undefined ? {} : { cookie: `${SESSION_COOKIE}=${cookie}` } }),
      new Date(clock.now),
    );

  /** Every record the owner's code keeps. */
  const records = () => hub.store.kvList('owner:', clock.now, { limit: 1000 });

  return { ...hub, clock, request, post, enroll, signIn, signedIn, records };
}

describe('owner: adding a passkey', () => {
  it('adds a passkey through a one-time link, and signs the owner in', async () => {
    const hub = await world();
    const passkey = await softPasskey(RP);
    const { done, cookie } = await hub.enroll(passkey);
    expect(done.body).toEqual({ ok: true, next: OWNER_PATH });
    expect(cookie).toMatch(/^bobo_[0-9a-f]{64}$/);
    const header = done.response.headers.get('set-cookie') ?? '';
    for (const part of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax', `Max-Age=${String(SESSION_MS / 1000)}`]) {
      expect(header).toContain(part);
    }
    expect(await hub.signedIn(cookie)).toBe(true);

    const page = await hub.request(OWNER_PATH, 'GET', undefined, { cookie: cookie ?? '' });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('knows 1 passkey of yours');
  });

  it('shows the link page without changing anything, and only while the link works', async () => {
    const hub = await world();
    const link = await newEnrollLink(hub.store, new Date(START));
    const before = JSON.stringify(await hub.records());
    const page = await hub.request(link.path);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<h1>Add your passkey</h1>');
    expect(html).toContain('1 Dec 2026, 10:15 UTC</time>, 15 minutes from now');
    expect(html).toContain(`<script>${OWNER_SCRIPT}</script>`);
    expect(JSON.stringify(await hub.records())).toBe(before);

    hub.clock.now = START + ENROLL_MS;
    const late = await hub.request(link.path);
    expect(late.status).toBe(404);
    expect(await late.text()).toContain('<h1>This link does not work</h1>');
    expect((await hub.post(`${link.path}/options`, {})).body).toEqual(FAILED);
  });

  it('adds one passkey per link, even when two answers arrive together', async () => {
    const hub = await world();
    const link = await newEnrollLink(hub.store, new Date(START));
    const a = await softPasskey(RP);
    const b = await softPasskey(RP);
    const optionsA = (await hub.post(`${link.path}/options`, {})).body['options'] as { challenge: string; rp: object };
    const optionsB = (await hub.post(`${link.path}/options`, {})).body['options'] as { challenge: string; rp: object };
    const [first, second] = await Promise.all([
      hub.post(link.path, { credential: await a.register(optionsA, ORIGIN) }),
      hub.post(link.path, { credential: await b.register(optionsB, ORIGIN) }),
    ]);
    expect([first.body['ok'], second.body['ok']].sort()).toEqual([false, true]);
    expect((await hub.records()).filter((r) => r.key.startsWith('owner:passkey:'))).toHaveLength(1);
    expect((await hub.request(link.path)).status).toBe(404);
  });

  it('refuses a link the hub never made', async () => {
    const hub = await world();
    const page = await hub.request(`${OWNER_PATH}/enroll/bobo_${'0'.repeat(64)}`);
    expect(page.status).toBe(404);
    expect((await hub.post(`${OWNER_PATH}/enroll/nothing/options`, {})).body).toEqual(FAILED);
  });

  it('refuses a passkey made for another site, made on another page, or that does not check the user', async () => {
    const hub = await world();
    const elsewhere = await hub.enroll(await softPasskey('evil.example'));
    expect(elsewhere.done.body).toEqual(FAILED);
    const otherPage = await hub.enroll(await softPasskey(RP), 'https://evil.example');
    expect(otherPage.done.body).toEqual(FAILED);
    const careless = await hub.enroll(await softPasskey(RP, { verified: false }));
    expect(careless.done.body).toEqual(FAILED);
    expect((await hub.records()).filter((r) => r.key.startsWith('owner:passkey:'))).toEqual([]);
    for (const attempt of [elsewhere, otherPage, careless]) expect(attempt.cookie).toBeUndefined();
  });

  it('does not take the challenge of one link for another, or a sign-in challenge', async () => {
    const hub = await world();
    const passkey = await softPasskey(RP);
    const one = await newEnrollLink(hub.store, new Date(START));
    const two = await newEnrollLink(hub.store, new Date(START));
    const forOne = (await hub.post(`${one.path}/options`, {})).body['options'] as { challenge: string; rp: object };
    expect((await hub.post(two.path, { credential: await passkey.register(forOne, ORIGIN) })).body).toEqual(FAILED);
    const signIn = (await hub.post(`${OWNER_PATH}/sign-in/options`, {})).body['options'] as { challenge: string };
    expect(
      (await hub.post(two.path, { credential: await passkey.register({ ...signIn, rp: { id: RP } }, ORIGIN) })).body,
    ).toEqual(FAILED);
  });

  it('accepts JSON only, and only from a page of this hub', async () => {
    const hub = await world();
    const link = await newEnrollLink(hub.store, new Date(START));
    expect((await hub.post(`${link.path}/options`, {}, { origin: null })).body).toEqual(FAILED);
    expect((await hub.post(`${link.path}/options`, {}, { origin: 'https://evil.example' })).body).toEqual(FAILED);
    expect((await hub.post(`${link.path}/options`, {}, { type: 'text/plain' })).body).toEqual(FAILED);
    expect((await hub.post(`${link.path}/options`, 'not json')).body).toEqual(FAILED);
    expect((await hub.post(`${link.path}/options`, [])).body).toEqual(FAILED);
    const big = await hub.post(link.path, { credential: 'x'.repeat(20_000) });
    expect(big.body).toEqual(FAILED);
  });

  it('can be asked for by whoever holds the setup token', async () => {
    const hub = await world();
    const token = 'owner-setup-token-0123456789abcdef-0123456789';
    const setup = createSetup({ store: hub.store, token, readRules: () => undefined, writeRules: () => undefined, now: () => new Date(START) });
    const answer = await setup.fetch(
      new Request(`${ORIGIN}/setup/owner-link`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }),
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    const body = (await answer.json()) as { url: string; expires_at: string };
    expect(body.url).toMatch(/^http:\/\/hub\.test\/owner\/enroll\/bobo_[0-9a-f]{64}$/);
    expect(body.expires_at).toBe('2026-12-01T10:15:00.000Z');
    expect((await hub.request(new URL(body.url).pathname)).status).toBe(200);
    const without = await setup.fetch(new Request(`${ORIGIN}/setup/owner-link`, { method: 'POST' }));
    expect(without.status).not.toBe(200);
  });
});

describe('owner: signing in', () => {
  async function enrolled() {
    const hub = await world();
    const passkey = await softPasskey(RP);
    await hub.enroll(passkey);
    return { hub, passkey };
  }

  it('signs the owner in with the passkey, and goes where it was asked to', async () => {
    const { hub, passkey } = await enrolled();
    const { done, cookie } = await hub.signIn(passkey, '/oauth/authorize?client=x');
    expect(done.body).toEqual({ ok: true, next: '/oauth/authorize?client=x' });
    expect(await hub.signedIn(cookie)).toBe(true);
  });

  it('shows the sign-in page, and sends a signed-in owner straight on', async () => {
    const { hub, passkey } = await enrolled();
    const page = await hub.request(`${OWNER_PATH}/sign-in?next=/somewhere`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('data-next="/somewhere"');
    const { cookie } = await hub.signIn(passkey);
    const again = await hub.request(`${OWNER_PATH}/sign-in?next=/somewhere`, 'GET', undefined, { cookie: cookie ?? '' });
    expect(again.status).toBe(303);
    expect(again.headers.get('location')).toBe('/somewhere');
    const anyone = await hub.request(OWNER_PATH);
    expect(anyone.status).toBe(303);
    expect(anyone.headers.get('location')).toBe(`${OWNER_PATH}/sign-in`);
  });

  it('refuses a passkey the owner never added, and a signature by another key', async () => {
    const { hub, passkey } = await enrolled();
    expect((await hub.signIn(await softPasskey(RP))).done.body).toEqual(FAILED);
    const impostor = await softPasskey(RP);
    const asked = await hub.post(`${OWNER_PATH}/sign-in/options`, {});
    const forged = (await impostor.signIn(asked.body['options'] as { challenge: string }, ORIGIN)) as Record<string, unknown>;
    const done = await hub.post(`${OWNER_PATH}/sign-in`, { credential: { ...forged, id: passkey.id, rawId: passkey.id } });
    expect(done.body).toEqual(FAILED);
  });

  it('refuses a response made on another page or without checking the user', async () => {
    const { hub, passkey } = await enrolled();
    expect((await hub.signIn(passkey, undefined, 'https://evil.example')).done.body).toEqual(FAILED);
    const asked = await hub.post(`${OWNER_PATH}/sign-in/options`, {});
    const unchecked = await passkey.signIn(asked.body['options'] as { challenge: string }, ORIGIN, { verified: false });
    expect((await hub.post(`${OWNER_PATH}/sign-in`, { credential: unchecked })).body).toEqual(FAILED);
    expect((await hub.signIn(passkey)).done.body['ok']).toBe(true);
  });

  it('takes each challenge once and for five minutes only', async () => {
    const { hub, passkey } = await enrolled();
    const { credential, done } = await hub.signIn(passkey);
    expect(done.body['ok']).toBe(true);
    expect((await hub.post(`${OWNER_PATH}/sign-in`, { credential })).body).toEqual(FAILED);

    const asked = await hub.post(`${OWNER_PATH}/sign-in/options`, {});
    hub.clock.now += CHALLENGE_MS;
    const late = await passkey.signIn(asked.body['options'] as { challenge: string }, ORIGIN);
    expect((await hub.post(`${OWNER_PATH}/sign-in`, { credential: late })).body).toEqual(FAILED);
  });

  it('does not sign in with a challenge that was issued for adding a passkey', async () => {
    const { hub, passkey } = await enrolled();
    const link = await newEnrollLink(hub.store, new Date(hub.clock.now));
    const forAdding = (await hub.post(`${link.path}/options`, {})).body['options'] as { challenge: string };
    const credential = await passkey.signIn(forAdding, ORIGIN);
    expect((await hub.post(`${OWNER_PATH}/sign-in`, { credential })).body).toEqual(FAILED);
  });

  it('names no passkey to whoever asks for sign-in options', async () => {
    const { hub } = await enrolled();
    const asked = await hub.post(`${OWNER_PATH}/sign-in/options`, {});
    const options = asked.body['options'] as Record<string, unknown>;
    expect(options['allowCredentials'] ?? []).toEqual([]);
    expect(options['userVerification']).toBe('required');
    expect(options['rpId']).toBe(RP);
  });

  it('ends a session after an hour, and at sign-out', async () => {
    const { hub, passkey } = await enrolled();
    const first = await hub.signIn(passkey);
    hub.clock.now += SESSION_MS - 1;
    expect(await hub.signedIn(first.cookie)).toBe(true);
    hub.clock.now += 1;
    expect(await hub.signedIn(first.cookie)).toBe(false);

    const second = await hub.signIn(passkey);
    // Only the hub's own page may sign the owner out.
    for (const origin of [null, 'https://evil.example', `${ORIGIN}.evil.example`]) {
      const refused = await hub.request(`${OWNER_PATH}/sign-out`, 'POST', undefined, { cookie: second.cookie ?? '', origin });
      expect(refused.status, String(origin)).toBe(400);
      expect(refused.headers.get('set-cookie')).toBeNull();
      expect(await hub.signedIn(second.cookie)).toBe(true);
    }
    const out = await hub.request(`${OWNER_PATH}/sign-out`, 'POST', undefined, { cookie: second.cookie ?? '' });
    expect(out.status).toBe(303);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await hub.signedIn(second.cookie)).toBe(false);
  });

  it('knows no one without a cookie, or with one it did not issue', async () => {
    const { hub } = await enrolled();
    expect(await hub.signedIn(undefined)).toBe(false);
    expect(await hub.signedIn(`bobo_${'1'.repeat(64)}`)).toBe(false);
    expect(await hub.signedIn('x'.repeat(5000))).toBe(false);
  });
});

describe('owner: what is kept, and what the pages allow', () => {
  it('keeps no link, cookie or challenge that could be used: only their hashes, or nothing', async () => {
    const hub = await world();
    const passkey = await softPasskey(RP);
    const { link, cookie } = await hub.enroll(passkey);
    const kept = JSON.stringify(await hub.records());
    expect(kept).not.toContain(link.path.split('/').pop());
    expect(kept).not.toContain(cookie);
    expect((await hub.records()).filter((r) => r.key.startsWith('owner:challenge:'))).toEqual([]);
  });

  it('sends the pages with a content policy that lets only their own script and style run', async () => {
    const hub = await world();
    expect(createHash('sha256').update(OWNER_SCRIPT).digest('base64')).toBe(OWNER_SCRIPT_HASH);
    const page = await hub.request(`${OWNER_PATH}/sign-in`);
    const policy = page.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`script-src 'sha256-${OWNER_SCRIPT_HASH}'`);
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    const html = await page.text();
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(OWNER_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
  });

  it('escapes where to go next, and goes nowhere off this hub', async () => {
    const hub = await world();
    const page = await hub.request(`${OWNER_PATH}/sign-in?next=${encodeURIComponent('/a"><script>x</script>')}`);
    const html = await page.text();
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('data-next="/a&quot;&gt;&lt;script&gt;x&lt;/script&gt;"');
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'evil', '', '/a\nb', 42, undefined, `/${'a'.repeat(4096)}`]) {
      expect(safeNext(bad), String(bad)).toBe(OWNER_PATH);
    }
    expect(safeNext('/oauth/authorize?x=1')).toBe('/oauth/authorize?x=1');
  });
});

describe('what the passkey page says when it fails', () => {
  type Answer = { ok: boolean; error?: string; options?: unknown };
  const named = (name: string, message = 'words for the makers of the browser') => Object.assign(new Error(message), { name });

  /** Runs the script of the page in a page that has only what it uses, presses the button, and returns what it says. */
  async function press(mode: 'enroll' | 'sign-in', answer: Answer | 'nothing', failure?: Error): Promise<string> {
    let click: () => Promise<void> = () => Promise.reject(new Error('nothing listens'));
    const status = { textContent: '' };
    const button = {
      dataset: { mode, options: '/o', submit: '/s', next: '' },
      disabled: false,
      addEventListener: (_: string, run: () => Promise<void>) => {
        click = run;
      },
    };
    const fail = () => Promise.reject(failure ?? new Error('not asked'));
    runInNewContext(OWNER_SCRIPT, {
      window: { PublicKeyCredential: {} },
      navigator: { credentials: { create: fail, get: fail } },
      document: { getElementById: (id: string) => (id === 'go' ? button : status) },
      fetch: () => (answer === 'nothing' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ json: () => Promise.resolve(answer) })),
      atob,
      btoa,
    });
    await click();
    expect(button.disabled).toBe(false);
    return status.textContent;
  }
  const asked: Answer = { ok: true, options: { challenge: 'AAAA', user: { id: 'AAAA' } } };

  it('shows no words of the browser, and says what a passkey needs', async () => {
    for (const mode of ['enroll', 'sign-in'] as const) {
      for (const name of ['UnknownError', 'NotReadableError', 'NotAllowedError', 'InvalidStateError']) {
        const said = await press(mode, asked, named(name));
        expect(said, name).not.toContain('makers');
        expect(said, name).toMatch(/screen lock|Sign in with it/);
      }
    }
    expect(await press('enroll', asked, named('UnknownError'))).toContain('Google Account');
    expect(await press('enroll', asked, named('NotAllowedError'))).toMatch(/^The passkey was not used\. Try again\./);
    expect(await press('enroll', asked, named('InvalidStateError'))).toBe('This hub already has a passkey here. Sign in with it.');
  });

  it("shows the hub's own words as they are, and says so when the hub is not reached", async () => {
    expect(await press('enroll', { ok: false, error: 'This link does not work.' })).toBe('This link does not work.');
    expect(await press('sign-in', { ok: false })).toBe('That did not work. Try again.');
    expect(await press('sign-in', 'nothing')).toBe('The hub did not answer as it should. Check your connection and try again.');
  });
});
