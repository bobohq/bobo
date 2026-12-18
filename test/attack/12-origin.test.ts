// Attack: a web page the owner happens to open calls the hub from the
// owner's browser. Bots are not browsers: a request that carries an Origin
// header is refused at /mcp and at /setup, with a real key or token, before
// anything is read. The owner's own pages take a POST only from the hub's
// origin, so a page elsewhere cannot sign the owner out either.

import { describe, expect, it } from 'vitest';

import { newEnrollLink, OWNER_PATH, SESSION_COOKIE } from '../../src/hub/index';
import { softPasskey } from '../helpers/passkey';
import { ORIGIN, SETUP_TOKEN, startAttackHub, type AttackHub } from './harness';

const ORIGINS = ['https://evil.example', 'null', 'http://hub.test', 'https://hub.test.evil.example', 'file://'];

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'page', version: '0' } },
});

describe('the Origin header', () => {
  it('refuses a web page at /mcp, even with a real key', async () => {
    const hub = await startAttackHub();
    const before = await hub.snapshot();

    for (const origin of ORIGINS) {
      for (const method of ['GET', 'POST', 'DELETE']) {
        const response = await hub.open('/mcp', {
          method,
          headers: {
            origin,
            authorization: `Bearer ${hub.keys.finance}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          ...(method === 'POST' ? { body: INITIALIZE } : {}),
        });
        expect(response.status, `${method} ${origin}`).toBe(403);
      }
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('a bot whose client sends an Origin is refused too, and sends nothing', async () => {
    const hub = await startAttackHub();
    await expect(hub.bot('muse', { origin: 'https://evil.example' })).rejects.toThrow();
    expect(await hub.store.readLog()).toEqual([]);
  });

  it('refuses a web page at /setup, even with the setup token', async () => {
    const hub = await startAttackHub();
    const rules = hub.rules();

    for (const origin of ORIGINS) {
      const headers = { origin, authorization: `Bearer ${SETUP_TOKEN}` };
      expect((await hub.open('/setup/rules', { headers })).status, origin).toBe(403);
      const put = await hub.open('/setup/rules', { method: 'PUT', headers, body: 'bots: {}\nrules: []\n' });
      expect(put.status, origin).toBe(403);
      const key = await hub.open('/setup/bots/finance/key', { method: 'POST', headers });
      expect(key.status, origin).toBe(403);
    }
    expect(hub.rules()).toBe(rules);
  });
});

/** Adds a passkey through a one-time link, as the owner does, and signs in with it. */
async function signedInOwner(hub: AttackHub): Promise<string> {
  const passkey = await softPasskey(new URL(ORIGIN).hostname);
  const post = (path: string, body: unknown) =>
    hub.open(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const link = await newEnrollLink(hub.store, new Date(hub.clock.now));
  const enrollOptions = (await (await post(`${link.path}/options`, {})).json()) as {
    options: { challenge: string; rp: { id?: string } };
  };
  expect((await post(link.path, { credential: await passkey.register(enrollOptions.options, ORIGIN) })).status).toBe(200);

  const signInOptions = (await (await post(`${OWNER_PATH}/sign-in/options`, {})).json()) as {
    options: { challenge: string };
  };
  const done = await post(`${OWNER_PATH}/sign-in`, { credential: await passkey.signIn(signInOptions.options, ORIGIN) });
  const cookie = /__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1];
  expect(cookie).toBeTruthy();
  return cookie ?? '';
}

describe('signing the owner out', () => {
  it('only a page of this hub can do it', async () => {
    const hub = await startAttackHub();
    const cookie = await signedInOwner(hub);
    const signedIn = async () =>
      (await hub.open(OWNER_PATH, { headers: { cookie: `${SESSION_COOKIE}=${cookie}` }, redirect: 'manual' })).status;
    expect(await signedIn()).toBe(200);

    // A page elsewhere posts to the sign-out route from the owner's browser,
    // which sends the session cookie along. A form post, a fetch with no
    // body, an Origin left out and a lookalike origin are all refused.
    for (const origin of [...ORIGINS.filter((o) => o !== ORIGIN), 'https://hub.test', 'http://hub.test:8787', undefined]) {
      for (const shape of ['form', 'empty'] as const) {
        const headers: Record<string, string> = { cookie: `${SESSION_COOKIE}=${cookie}` };
        if (origin !== undefined) headers['origin'] = origin;
        if (shape === 'form') headers['content-type'] = 'application/x-www-form-urlencoded';
        const response = await hub.open(`${OWNER_PATH}/sign-out`, {
          method: 'POST',
          headers,
          ...(shape === 'form' ? { body: '' } : {}),
          redirect: 'manual',
        });
        expect(response.status, `${shape} ${String(origin)}`).toBe(400);
        expect(response.headers.get('set-cookie'), `${shape} ${String(origin)}`).toBeNull();
        expect(await signedIn(), `${shape} ${String(origin)}`).toBe(200);
      }
    }

    // The hub's own page still signs the owner out, and the session is gone.
    const out = await hub.open(`${OWNER_PATH}/sign-out`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${cookie}` },
      redirect: 'manual',
    });
    expect(out.status).toBe(303);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await signedIn()).not.toBe(200);
  });
});
