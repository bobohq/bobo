// Attack: a web page the owner happens to open calls the hub from the
// owner's browser. Bots are not browsers: a request that carries an Origin
// header is refused at /mcp and at /setup, with a real key or token, before
// anything is read.

import { describe, expect, it } from 'vitest';

import { SETUP_TOKEN, startAttackHub } from './harness';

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
