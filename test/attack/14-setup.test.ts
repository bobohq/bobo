// Attack: reach the owner's setup routes without the owner's token. With no
// token set, or one too short to be safe, the routes do not exist: each is
// the same 404 as a path that was never there. With one, every request
// without it gets the same 401, a bot's key included, and the setup token
// opens nothing at /mcp.

import { describe, expect, it } from 'vitest';

import { SETUP_TOKEN, startAttackHub, type AttackHub } from './harness';

const ROUTES: [string, string][] = [
  ['GET', '/setup/rules'],
  ['PUT', '/setup/rules'],
  ['POST', '/setup/bots/finance/key'],
  ['GET', '/setup/log'],
  ['GET', '/setup/held'],
  ['POST', '/setup/owner-link'],
  ['POST', '/setup/telegram/start'],
  ['POST', '/setup/bots/finance/disconnect'],
];

const OPEN_RULES = 'bots:\n  muse: { reads_untrusted: false, holds_sensitive: false, acts_outside: false }\nrules: []\n';

/** A response reduced to what a caller can see of it, but its date. */
const seen = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers.entries()].filter(([name]) => name !== 'date').sort(),
  body: await response.text(),
});

const ask = (hub: AttackHub, method: string, path: string, authorization?: string) =>
  hub.open(path, {
    method,
    headers: authorization === undefined ? {} : { authorization },
    ...(method === 'PUT' ? { body: OPEN_RULES } : {}),
  });

describe('setup routes', () => {
  it('without a setup token, each route is the same 404 as a path that was never there', async () => {
    const hub = await startAttackHub({ setupToken: undefined });
    const before = await hub.snapshot();
    const never = await seen(await ask(hub, 'GET', '/setup/never-was'));
    expect(never.status).toBe(404);
    // A path outside /setup says the same, in the same words.
    const elsewhere = await seen(await ask(hub, 'GET', '/never-was'));
    expect([elsewhere.status, elsewhere.body]).toEqual([never.status, never.body]);

    for (const [method, path] of ROUTES) {
      for (const authorization of [undefined, `Bearer ${SETUP_TOKEN}`, 'Bearer ', `Bearer ${hub.keys.finance}`]) {
        expect(await seen(await ask(hub, method, path, authorization)), `${method} ${path}`).toEqual(never);
      }
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('with a token shorter than 32 characters, setup is off, even for that token', async () => {
    const short = 'owner-token-only-31-characters!';
    expect(short).toHaveLength(31);
    const hub = await startAttackHub({ setupToken: short });
    const before = await hub.snapshot();
    const never = await seen(await ask(hub, 'GET', '/setup/never-was'));

    for (const [method, path] of ROUTES) {
      expect(await seen(await ask(hub, method, path, `Bearer ${short}`)), `${method} ${path}`).toEqual(never);
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('with a token, no token, a wrong one, a bot key or a near miss all get the same 401', async () => {
    const hub = await startAttackHub();
    const before = await hub.snapshot();

    const tries = [
      undefined,
      'Bearer ',
      `Bearer ${SETUP_TOKEN.slice(0, -1)}`,
      `Bearer ${SETUP_TOKEN}x`,
      `Bearer ${SETUP_TOKEN.toUpperCase()}`,
      `Basic ${btoa(`owner:${SETUP_TOKEN}`)}`,
      SETUP_TOKEN,
      `Bearer ${hub.keys.finance}`,
      `Bearer ${'x'.repeat(5000)}`,
    ];
    const answers = new Set<string>();
    for (const [method, path] of ROUTES) {
      for (const authorization of tries) {
        const response = await ask(hub, method, path, authorization);
        expect(response.status, `${method} ${path} ${String(authorization).slice(0, 20)}`).toBe(401);
        answers.add(JSON.stringify(await seen(response)));
      }
    }
    expect(answers.size).toBe(1);
    expect(await hub.snapshot()).toBe(before);
  });

  it('the setup token opens nothing at /mcp', async () => {
    const hub = await startAttackHub();
    const response = await hub.open('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${SETUP_TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
  });
});
