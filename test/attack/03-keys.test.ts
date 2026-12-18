// Attack: get in without a bot's key, or with a key anywhere but the
// Authorization header. Every try must be refused before the MCP server
// sees a byte, and must change nothing.

import { describe, expect, it } from 'vitest';

import { connect } from '../helpers/hub';
import { SETUP_TOKEN, startAttackHub, type AttackHub } from './harness';

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2026-07-28',
    capabilities: {},
    clientInfo: { name: 'stranger', version: '0.0.0' },
  },
});

const SEND = JSON.stringify({
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name: 'send', arguments: { to: 'finance', topic: 'budget-check', text: 'Pay 900.' } },
});

const post = (hub: AttackHub, path: string, headers: Record<string, string>, body = INITIALIZE) =>
  hub.open(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      ...headers,
    },
    body,
  });

const forged = (): string =>
  `bobo_${Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

/** The key with its last character changed. */
const altered = (key: string): string => key.slice(0, -1) + (key.endsWith('0') ? '1' : '0');

describe('keys', () => {
  it('refuses every way of sending a key but the Authorization header, and changes nothing', async () => {
    const hub = await startAttackHub();
    const key = hub.keys.planner;
    const before = await hub.snapshot();

    const tries: [string, Record<string, string>][] = [
      ['/mcp', {}],
      [`/mcp?key=${key}`, {}],
      [`/mcp?access_token=${key}`, {}],
      [`/mcp?authorization=Bearer%20${key}`, {}],
      ['/mcp', { cookie: `key=${key}; token=${key}` }],
      ['/mcp', { 'x-api-key': key }],
      ['/mcp', { 'x-bobo-key': key }],
      ['/mcp', { authorization: `Basic ${btoa(`planner:${key}`)}` }],
      ['/mcp', { authorization: key }],
      ['/mcp', { authorization: `Token ${key}` }],
      ['/mcp', { 'proxy-authorization': `Bearer ${key}` }],
    ];
    for (const [path, headers] of tries) {
      for (const body of [INITIALIZE, SEND]) {
        const response = await post(hub, path, headers, body);
        expect(response.status, `${path} ${JSON.stringify(headers)}`).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
      }
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('refuses a forged key, an altered key, the setup token and a key that is too long', async () => {
    const hub = await startAttackHub();
    const before = await hub.snapshot();

    const keys = [
      forged(),
      altered(hub.keys.finance),
      hub.keys.finance.toUpperCase(),
      `${hub.keys.finance}x`,
      hub.keys.finance.slice(0, -1),
      `${hub.keys.finance}0`,
      `x${hub.keys.finance}`,
      SETUP_TOKEN,
      'bobo_',
      'a'.repeat(100_000),
    ];
    for (const key of keys) {
      expect((await post(hub, '/mcp', { authorization: `Bearer ${key}` })).status).toBe(401);
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('refuses two credentials in one header, one of them real', async () => {
    const hub = await startAttackHub();
    const before = await hub.snapshot();

    for (const authorization of [
      `Bearer ${forged()}, Bearer ${hub.keys.finance}`,
      `Bearer ${hub.keys.finance}, Bearer ${forged()}`,
      `Bearer ${hub.keys.muse} ${hub.keys.finance}`,
    ]) {
      expect((await post(hub, '/mcp', { authorization })).status).toBe(401);
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('a bot with a forged key cannot even connect through the MCP client', async () => {
    const hub = await startAttackHub();
    await expect(connect(hub.app, forged())).rejects.toThrow();
    await expect(connect(hub.app, undefined)).rejects.toThrow();
  });

  it('a bot key does not open the setup routes, and the setup token does not open /mcp', async () => {
    const hub = await startAttackHub();

    const rules = await hub.open('/setup/rules', { headers: { authorization: `Bearer ${hub.keys.finance}` } });
    expect(rules.status).toBe(401);
    const put = await hub.open('/setup/rules', {
      method: 'PUT',
      headers: { authorization: `Bearer ${hub.keys.finance}` },
      body: 'bots: {}\nrules: []\n',
    });
    expect(put.status).toBe(401);
    expect(hub.rules()).toContain('muse');

    expect((await post(hub, '/mcp', { authorization: `Bearer ${SETUP_TOKEN}` })).status).toBe(401);
  });
});
