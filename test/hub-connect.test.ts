// The owner's page for connecting a bot that signs in with OAuth. The OAuth
// library is Workers-only, so here it is a stand-in that records what the hub
// asks of it; test/worker-oauth.test.ts runs the real one.
//
// What must hold: only the owner, signed in, on a page of this hub, can
// connect an app; the app becomes one of the owner's registered bots and
// nothing else; everything the app said about itself is shown as text; and a
// broken request goes back to the app only when the library says that is safe.

import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import {
  AUTHORIZE_PATH,
  connectRoutes,
  newEnrollLink,
  OAUTH_SCOPE,
  safeNext,
  SESSION_COOKIE,
  type ConnectOAuth,
} from '../src/hub/index';
import { PAGE_STYLE_HASH } from '../src/hub/approval-page';
import { MAX_NAME_SHOWN, type ConnectFacts } from '../src/hub/connect-page';
import { MAX_APPS_COUNTED } from '../src/hub/connect';
import { hasKey } from '../src/hub/keys';
import { OAUTH_PREFIX } from '../src/hub/oauth-store';
import { OWNER_PATH } from '../src/hub/owner';
import { softPasskey } from './helpers/passkey';
import { BOTS, startHub } from './helpers/hub';

const ORIGIN = 'http://hub.test';
const REDIRECT = 'https://bot.example/callback';
const START = Date.parse('2026-12-01T10:00:00.000Z');

class Expected extends Error {
  constructor(readonly redirectTo?: string) {
    super('expected');
  }
}

interface Asked {
  id: string;
}

/** A stand-in for the library: it records every call, and answers as told. */
function standIn(facts: Partial<ConnectFacts> = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const failures: Partial<Record<keyof ConnectOAuth<Asked>, Error>> = {};
  const record = (name: keyof ConnectOAuth<Asked>, args: unknown[]) => {
    calls.push({ name, args });
    const failure = failures[name];
    if (failure !== undefined) throw failure;
  };
  const oauth: ConnectOAuth<Asked> = {
    parseAuthRequest(request) {
      record('parseAuthRequest', [request.url]);
      return Promise.resolve({ id: 'asked-1' });
    },
    describeConsent(asked) {
      record('describeConsent', [asked]);
      return Promise.resolve({
        clientName: 'Muse',
        redirectHost: 'bot.example',
        redirectUri: REDIRECT,
        redirectIsLoopback: false,
        ...facts,
      });
    },
    beginConsent(asked) {
      record('beginConsent', [asked]);
      return Promise.resolve({
        handle: 'handle-1',
        headers: new Headers({ 'set-cookie': '__Host-oauth-consent-x=1; Path=/; Secure; HttpOnly' }),
      });
    },
    approveConsent(_request, handle, options) {
      record('approveConsent', [handle, options]);
      return Promise.resolve({
        request: { id: 'asked-1' },
        headers: new Headers({ 'set-cookie': '__Host-oauth-consent-x=; Max-Age=0' }),
      });
    },
    denyConsent(_request, handle) {
      record('denyConsent', [handle]);
      return Promise.resolve({
        redirectTo: `${REDIRECT}?error=access_denied`,
        headers: new Headers({ location: `${REDIRECT}?error=access_denied` }),
      });
    },
    completeAuthorization(options) {
      record('completeAuthorization', [options]);
      return Promise.resolve({ redirectTo: `${REDIRECT}?code=abc&state=s` });
    },
  };
  return { oauth, calls, failures, called: (name: string) => calls.filter((call) => call.name === name) };
}

async function world(facts: Partial<ConnectFacts> = {}) {
  const clock = { now: START };
  const now = () => new Date(clock.now);
  const hub = await startHub({ now });
  const library = standIn(facts);
  const rules = { current: { bots: BOTS, rules: [] } as unknown };
  const connect = connectRoutes<Asked>({
    store: hub.store,
    now,
    loadRules: () => rules.current,
    expected: (error) =>
      error instanceof Expected ? (error.redirectTo === undefined ? {} : { redirectTo: error.redirectTo }) : undefined,
  });
  const app = new Hono();
  app.all(AUTHORIZE_PATH, (c) => connect.fetch(c.req.raw, { oauth: library.oauth }));
  app.all('*', (c) => hub.app.fetch(c.req.raw));

  const fetch = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, init));

  /** Adds a passkey and returns the owner's session cookie. */
  const signIn = async (): Promise<string> => {
    const passkey = await softPasskey('hub.test');
    const link = await newEnrollLink(hub.store, now());
    const post = (path: string, body: unknown) =>
      fetch(path, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const asked = (await (await post(`${link.path}/options`, {})).json()) as {
      options: { challenge: string; rp: { id?: string } };
    };
    const done = await post(link.path, { credential: await passkey.register(asked.options, ORIGIN) });
    const cookie = /__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1];
    if (cookie === undefined) throw new Error('no session');
    return `${SESSION_COOKIE}=${cookie}`;
  };

  const answer = (
    fields: Record<string, string>,
    options: { cookie?: string; origin?: string | null; type?: string } = {},
  ) => {
    const headers = new Headers({ 'content-type': options.type ?? 'application/x-www-form-urlencoded' });
    if (options.origin !== null) headers.set('origin', options.origin ?? ORIGIN);
    if (options.cookie !== undefined) headers.set('cookie', options.cookie);
    return fetch(AUTHORIZE_PATH, { method: 'POST', headers, body: new URLSearchParams(fields).toString() });
  };

  return { hub, clock, rules, library, fetch, signIn, answer };
}

const ASK = `${AUTHORIZE_PATH}?client_id=c1&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s&code_challenge=x&code_challenge_method=S256`;

describe('connect: the page', () => {
  it('sends the owner to sign in first, and brings them back to the same request', async () => {
    const { fetch } = await world();
    const response = await fetch(ASK);
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location') ?? '', ORIGIN);
    expect(location.pathname).toBe(`${OWNER_PATH}/sign-in`);
    const next = location.searchParams.get('next');
    expect(next).toBe(ASK);
    expect(safeNext(next)).toBe(ASK);
  });

  it('shows the signed-in owner which app asks, and lets them pick one of their bots', async () => {
    const { fetch, signIn, library } = await world();
    const response = await fetch(ASK, { headers: { cookie: await signIn() } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<dd>Muse</dd>');
    expect(html).toContain('cannot check it');
    expect(html).toContain('<dd>bot.example</dd>');
    expect(html).toContain('name="handle" value="handle-1"');
    // The hub's bots, in order, and nothing else to choose from.
    const bots = [...html.matchAll(/name="bot" value="([^"]+)"/g)].map((match) => match[1]);
    expect(bots).toEqual(['calendar', 'finance', 'whatsapp']);
    expect(html).toContain('value="connect"');
    expect(html).not.toContain('<script');
    // The library's cookie ties the page to this browser.
    expect(response.headers.get('set-cookie')).toContain('__Host-oauth-consent-x=1');
    expect(library.called('beginConsent')).toHaveLength(1);
  });

  it('may send the browser on to the app, and nowhere else, and cannot be framed or cached', async () => {
    const { fetch, signIn } = await world();
    const response = await fetch(ASK, { headers: { cookie: await signIn() } });
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toBe(
      `default-src 'none'; style-src 'sha256-${PAGE_STYLE_HASH}'; form-action 'self' https://bot.example; base-uri 'none'; frame-ancestors 'none'`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    // So that the browser sends the page's own Origin with the form.
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
  });

  it('says when the name was checked, and warns about a program on this device', async () => {
    const checked = await world({ clientName: 'Grok', clientDomain: 'grok.example' });
    const page = await (await checked.fetch(ASK, { headers: { cookie: await checked.signIn() } })).text();
    expect(page).toContain('Published by <strong>grok.example</strong>.');
    expect(page).not.toContain('cannot check it');
    expect(page).not.toContain('program on this device');

    const local = await world({ redirectHost: '127.0.0.1', redirectUri: 'http://127.0.0.1:9999/cb', redirectIsLoopback: true });
    const response = await local.fetch(ASK, { headers: { cookie: await local.signIn() } });
    expect(await response.text()).toContain('program on this device');
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self' http://127.0.0.1:9999;");
  });

  it('shows what the app says about itself as text, with nothing hidden in it', async () => {
    const { fetch, signIn } = await world({
      clientName: 'Mu‮se</dd><script>alert(1)</script>',
      redirectHost: '"><img src=x>',
    });
    const html = await (await fetch(ASK, { headers: { cookie: await signIn() } })).text();
    expect(html).toContain('<dd>Mu[U+202E]se&lt;/dd&gt;&lt;script&gt;alert(1)&lt;/script&gt;</dd>');
    expect(html).toContain('<dd>&quot;&gt;&lt;img src=x&gt;</dd>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
  });

  it('cuts a very long name', async () => {
    const { fetch, signIn } = await world({ clientName: 'M'.repeat(500) });
    const html = await (await fetch(ASK, { headers: { cookie: await signIn() } })).text();
    expect(html).toContain(`<dd>${'M'.repeat(MAX_NAME_SHOWN)}…</dd>`);
  });

  it('offers only to refuse while the hub has no bots', async () => {
    const { fetch, signIn, rules } = await world();
    const cookie = await signIn();
    rules.current = undefined;
    const html = await (await fetch(ASK, { headers: { cookie } })).text();
    expect(html).toContain('no bots yet');
    expect(html).not.toContain('value="connect"');
    expect(html).toContain('value="refuse"');
  });

  it('sends a broken request back to the app only when the library says that is safe', async () => {
    const back = await world();
    back.library.failures.parseAuthRequest = new Expected(`${REDIRECT}?error=invalid_request`);
    const sent = await back.fetch(ASK);
    expect(sent.status).toBe(302);
    expect(sent.headers.get('location')).toBe(`${REDIRECT}?error=invalid_request`);

    const here = await world();
    here.library.failures.parseAuthRequest = new Expected();
    const shown = await here.fetch(ASK);
    expect(shown.status).toBe(400);
    expect(await shown.text()).toContain('Nothing was connected');
    // A broken request is refused before anyone is asked to sign in.
    expect(shown.headers.get('location')).toBeNull();

    const odd = await world();
    odd.library.failures.parseAuthRequest = new Error('boom');
    const failed = await odd.fetch(ASK);
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain('boom');
  });
});

describe('connect: the answer', () => {
  it('connects the app as the bot the owner picked, with the one scope', async () => {
    const { signIn, answer, library } = await world();
    const response = await answer({ handle: 'handle-1', decision: 'connect', bot: 'calendar' }, { cookie: await signIn() });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${REDIRECT}?code=abc&state=s`);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(library.called('approveConsent')[0]?.args).toEqual(['handle-1', { scope: [OAUTH_SCOPE] }]);
    expect(library.called('completeAuthorization')[0]?.args).toEqual([
      {
        request: { id: 'asked-1' },
        userId: 'calendar',
        metadata: { bot: 'calendar' },
        scope: [OAUTH_SCOPE],
        props: { bot: 'calendar' },
      },
    ]);
  });

  it('refuses, and tells the app so, when the owner says no', async () => {
    const { signIn, answer, library } = await world();
    const response = await answer({ handle: 'handle-1', decision: 'refuse' }, { cookie: await signIn() });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${REDIRECT}?error=access_denied`);
    expect(library.called('denyConsent')).toHaveLength(1);
    expect(library.called('completeAuthorization')).toHaveLength(0);
  });

  it('takes an answer only from the owner, signed in', async () => {
    const { answer, library, clock, signIn } = await world();
    const fields = { handle: 'handle-1', decision: 'connect', bot: 'calendar' };
    expect((await answer(fields)).status).toBe(403);
    expect((await answer(fields, { cookie: `${SESSION_COOKIE}=bobo_${'0'.repeat(64)}` })).status).toBe(403);
    const cookie = await signIn();
    clock.now += 61 * 60 * 1000;
    expect((await answer(fields, { cookie })).status).toBe(403);
    expect(library.called('approveConsent')).toHaveLength(0);
    expect(library.called('denyConsent')).toHaveLength(0);
  });

  it('takes an answer only from a page of this hub, as a form', async () => {
    const { answer, library, signIn } = await world();
    const cookie = await signIn();
    const fields = { handle: 'handle-1', decision: 'connect', bot: 'calendar' };
    expect((await answer(fields, { cookie, origin: null })).status).toBe(403);
    expect((await answer(fields, { cookie, origin: 'null' })).status).toBe(403);
    expect((await answer(fields, { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect((await answer(fields, { cookie, type: 'application/json' })).status).toBe(400);
    expect((await answer(fields, { cookie, type: 'text/plain' })).status).toBe(400);
    expect(library.called('approveConsent')).toHaveLength(0);
  });

  it('connects an app only as a bot the hub has', async () => {
    const { answer, library, signIn } = await world();
    const cookie = await signIn();
    for (const bot of ['nobody', 'Calendar', '', 'calendar\n', '../calendar']) {
      const response = await answer({ handle: 'handle-1', decision: 'connect', bot }, { cookie });
      expect(response.status, bot).toBe(400);
    }
    expect((await answer({ handle: 'handle-1', decision: 'connect' }, { cookie })).status).toBe(400);
    expect(library.called('approveConsent')).toHaveLength(0);
  });

  it('registers a bot the rule file lists the first time it connects, with no key that works', async () => {
    const { answer, signIn, rules, hub } = await world();
    const muse = { reads_untrusted: true, holds_sensitive: false, acts_outside: true };
    rules.current = { bots: { ...BOTS, muse }, rules: [] };
    expect(await hub.store.getBot('muse')).toBeUndefined();
    const response = await answer({ handle: 'handle-1', decision: 'connect', bot: 'muse' }, { cookie: await signIn() });
    expect(response.status).toBe(302);
    const stored = await hub.store.getBot('muse');
    expect(stored?.facts).toEqual(muse);
    expect(stored?.key_hash).toMatch(/^[0-9a-f]{64}$/);
    // Nobody was shown that key, so the hub does not count it as one.
    expect(await hasKey(hub.store, 'muse', START)).toBe(false);
    expect(await hasKey(hub.store, 'calendar', START)).toBe(true);
    // A bot that was registered already keeps its key.
    const before = await hub.store.getBot('calendar');
    await answer({ handle: 'handle-1', decision: 'connect', bot: 'calendar' }, { cookie: await signIn() });
    expect(await hub.store.getBot('calendar')).toEqual(before);
  });

  it('offers and connects only the bots the rule file lists now', async () => {
    const { answer, fetch, signIn, rules, library } = await world();
    const cookie = await signIn();
    rules.current = { bots: { calendar: BOTS.calendar }, rules: [] };
    const html = await (await fetch(ASK, { headers: { cookie } })).text();
    expect([...html.matchAll(/name="bot" value="([^"]+)"/g)].map((match) => match[1])).toEqual(['calendar']);
    // finance still has a key, but the file no longer lists it.
    expect((await answer({ handle: 'handle-1', decision: 'connect', bot: 'finance' }, { cookie })).status).toBe(400);
    expect(library.called('approveConsent')).toHaveLength(0);
  });

  it('refuses an answer it does not understand', async () => {
    const { answer, library, signIn } = await world();
    const cookie = await signIn();
    expect((await answer({ handle: 'handle-1', decision: 'yes', bot: 'calendar' }, { cookie })).status).toBe(400);
    expect((await answer({ decision: 'connect', bot: 'calendar' }, { cookie })).status).toBe(400);
    expect((await answer({ handle: 'h'.repeat(600), decision: 'connect', bot: 'calendar' }, { cookie })).status).toBe(400);
    expect((await answer({ handle: 'handle-1', decision: 'connect', bot: 'calendar', pad: 'x'.repeat(20_000) }, { cookie })).status).toBe(400);
    expect(library.called('approveConsent')).toHaveLength(0);
  });

  it('shows the same page when the library refuses the answer, and connects nothing', async () => {
    const { answer, library, signIn } = await world();
    library.failures.approveConsent = new Expected();
    const response = await answer({ handle: 'handle-1', decision: 'connect', bot: 'calendar' }, { cookie: await signIn() });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Nothing was connected');
    expect(library.called('completeAuthorization')).toHaveLength(0);
  });
});

describe('connect: what the owner is told, and what the log keeps', () => {
  const choiceOf = (html: string, bot: string): string =>
    new RegExp(`value="${bot}" required> (.*)</label>`).exec(html)?.[1] ?? '';

  it('says for each bot what connecting gives away, and what that bot already has', async () => {
    const { fetch, signIn, hub, rules } = await world();
    rules.current = { bots: { ...BOTS, muse: BOTS.calendar }, rules: [] };
    const cookie = await signIn();
    // Two apps are connected as finance already; muse has neither a key nor an app.
    for (const grant of ['g1', 'g2']) await hub.store.kvPut(`${OAUTH_PREFIX}grant:finance:${grant}`, '{}');
    await hub.store.kvPut(`${OAUTH_PREFIX}grant:financex:g3`, '{}');
    const html = await (await fetch(ASK, { headers: { cookie } })).text();
    expect(html).toContain("The app becomes the bot you pick. It reads that bot's messages and sends as that bot");
    expect(choiceOf(html, 'calendar')).toBe(
      "<strong>calendar</strong>: this app will read calendar's messages and send as calendar. Already connected: a key.",
    );
    expect(choiceOf(html, 'finance')).toBe(
      "<strong>finance</strong>: this app will read finance's messages and send as finance. Already connected: a key and 2 other apps.",
    );
    expect(choiceOf(html, 'muse')).toBe("<strong>muse</strong>: this app will read muse's messages and send as muse.");
  });

  it('counts apps up to a limit', async () => {
    const { fetch, signIn, hub } = await world();
    const cookie = await signIn();
    await hub.store.kvPut(`${OAUTH_PREFIX}grant:whatsapp:only`, '{}');
    expect(choiceOf(await (await fetch(ASK, { headers: { cookie } })).text(), 'whatsapp')).toContain('a key and another app.');
    for (let n = 0; n < MAX_APPS_COUNTED + 5; n += 1) await hub.store.kvPut(`${OAUTH_PREFIX}grant:whatsapp:${String(n)}`, '{}');
    expect(choiceOf(await (await fetch(ASK, { headers: { cookie } })).text(), 'whatsapp')).toContain(
      `a key and ${String(MAX_APPS_COUNTED)} or more apps.`,
    );
  });

  it('logs which app became which bot, with its name as shown, before the app gets a code', async () => {
    const { signIn, answer, hub, library } = await world({ clientName: 'Muse ‮', clientDomain: 'muse.example' });
    library.failures.completeAuthorization = new Error('the library failed');
    const response = await answer({ handle: 'handle-1', decision: 'connect', bot: 'finance' }, { cookie: await signIn() });
    expect(response.status).toBe(500);
    const log = await hub.store.readLog();
    expect(log.map((entry) => entry.event)).toEqual([
      {
        type: 'connection',
        at: new Date(START).toISOString(),
        bot: 'finance',
        client: 'Muse [U+202E]',
        client_domain: 'muse.example',
        redirect_host: 'bot.example',
      },
    ]);
  });

  it('logs nothing when the owner refuses, or the answer is refused', async () => {
    const { signIn, answer, hub } = await world();
    const cookie = await signIn();
    await answer({ handle: 'handle-1', decision: 'refuse' }, { cookie });
    await answer({ handle: 'handle-1', decision: 'connect', bot: 'nobody' }, { cookie });
    await answer({ handle: 'handle-1', decision: 'connect', bot: 'finance' }, { cookie, origin: 'https://evil.example' });
    expect(await hub.store.readLog()).toEqual([]);
  });
});
