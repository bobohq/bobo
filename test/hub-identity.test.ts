// Sign-in: a bot is whoever its key says it is. A request without a registered
// key gets nothing, and never reaches the MCP server.

import { describe, expect, it } from 'vitest';

import { PRODUCT_NAME } from '../src/hub/brand';
import { botsInRuleFile, generateKey, hashKey, identify, registerBot } from '../src/hub/index';
import { bearerKey, constantTimeEqual, NO_KEY_IN_USE } from '../src/hub/keys';
import { MemoryStore } from '../src/store/index';
import { BOTS, HUB_URL, startHub } from './helpers/hub';

const facts = BOTS.calendar;

const listTools = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

function post(headers: Record<string, string>, body = listTools, url = HUB_URL): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body,
  });
}

describe('keys', () => {
  it('generates a different 256-bit key each time', () => {
    const keys = new Set(Array.from({ length: 50 }, generateKey));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(new RegExp(`^${PRODUCT_NAME}_[0-9a-f]{64}$`));
  });

  it('stores the hash of a key and never the key', async () => {
    const store = new MemoryStore();
    const key = await registerBot(store, { id: 'calendar', facts });
    const stored = await store.getBot('calendar');
    expect(stored?.key_hash).toBe(await hashKey(key));
    expect(stored?.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(await store.listBots())).not.toContain(key);
    expect(JSON.stringify(await store.listBots())).not.toContain(key.slice(PRODUCT_NAME.length + 1));
  });

  it('refuses to register a bot whose id is not a valid name', async () => {
    const store = new MemoryStore();
    for (const id of ['', 'Calendar', '1st', 'a b', 'x'.repeat(33), 'finance\n']) {
      await expect(registerBot(store, { id, facts })).rejects.toThrow();
    }
    expect(await store.listBots()).toEqual([]);
  });

  it('identifies a bot by its key alone', async () => {
    const store = new MemoryStore();
    const calendar = await registerBot(store, { id: 'calendar', facts });
    const finance = await registerBot(store, { id: 'finance', facts: BOTS.finance });
    expect(await identify(store, calendar)).toEqual({ id: 'calendar', facts });
    expect(await identify(store, finance)).toEqual({ id: 'finance', facts: BOTS.finance });
  });

  it.each([
    ['a missing key', undefined],
    ['an empty key', ''],
    ['a key nobody has', `${PRODUCT_NAME}_${'0'.repeat(64)}`],
    ['a bot id instead of a key', 'calendar'],
    ['an oversized key', 'k'.repeat(10_000)],
  ])('identifies nobody for %s', async (_name, key) => {
    const store = new MemoryStore();
    await registerBot(store, { id: 'calendar', facts });
    expect(await identify(store, key)).toBeUndefined();
  });

  it('identifies nobody for a stored hash used as a key, or a near miss', async () => {
    const store = new MemoryStore();
    const key = await registerBot(store, { id: 'calendar', facts });
    const hash = (await store.getBot('calendar'))?.key_hash;
    expect(await identify(store, hash)).toBeUndefined();
    expect(await identify(store, key.slice(0, -1))).toBeUndefined();
    expect(await identify(store, `${key}0`)).toBeUndefined();
    expect(await identify(store, key.toUpperCase())).toBeUndefined();
    expect(await identify(store, ` ${key}`)).toBeUndefined();
  });

  it('stops identifying an old key once the bot has a new one', async () => {
    const store = new MemoryStore();
    const old = await registerBot(store, { id: 'calendar', facts });
    const fresh = await registerBot(store, { id: 'calendar', facts });
    expect(await identify(store, old)).toBeUndefined();
    expect((await identify(store, fresh))?.id).toBe('calendar');
  });

  it('compares strings without a shortcut', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'xbc')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });

  it('reads a key only from a well-formed Bearer header', () => {
    expect(bearerKey('Bearer abc')).toBe('abc');
    expect(bearerKey('bearer abc')).toBe('abc');
    for (const header of [undefined, '', 'abc', 'Bearer', 'Bearer ', 'Basic abc', 'Bearer a b']) {
      expect(bearerKey(header)).toBeUndefined();
    }
  });
});

describe('the MCP endpoint refuses', () => {
  it('a request with no key', async () => {
    const { app } = await startHub();
    const response = await app.fetch(post({}));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
    expect(await response.json()).toEqual({ error: 'unauthorized', error_description: NO_KEY_IN_USE });
    expect(NO_KEY_IN_USE).toBe(
      "No key in use came with this request. A bot's old key stops working when it gets a new one. The owner can make a new key on the setup page of the hub.",
    );
  });

  it('a request with a replaced key, in the same words as a key that never was', async () => {
    const { app, store, keys } = await startHub();
    await registerBot(store, { id: 'calendar', facts: { reads_untrusted: false, holds_sensitive: false, acts_outside: true } });
    const old = await app.fetch(post({ authorization: `Bearer ${keys.calendar}` }));
    const never = await app.fetch(post({ authorization: `Bearer ${generateKey()}` }));
    expect(old.status).toBe(401);
    expect(await old.text()).toBe(await never.text());
  });

  it('a request with a wrong key, in the same words as no key', async () => {
    const { app } = await startHub();
    const wrong = await app.fetch(post({ authorization: `Bearer ${generateKey()}` }));
    const none = await app.fetch(post({}));
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toBe(await none.text());
  });

  it.each([
    ['a bot id as the key', { authorization: 'Bearer calendar' }],
    ['a key without the Bearer scheme', { authorization: 'KEY' }],
    ['a key under Basic', { authorization: 'Basic KEY' }],
    ['a key in another header', { 'x-api-key': 'KEY' }],
    ['a name in a header', { 'x-bot-id': 'calendar', 'mcp-client-id': 'calendar' }],
  ])('%s', async (_name, headers) => {
    const { app, keys } = await startHub();
    const filled = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [name, value.replace('KEY', keys.calendar)]),
    );
    expect((await app.fetch(post(filled))).status).toBe(401);
  });

  it('a key in the address', async () => {
    const { app, keys } = await startHub();
    const inQuery = await app.fetch(post({}, listTools, `${HUB_URL}?key=${keys.calendar}`));
    const inPath = await app.fetch(post({}, listTools, `${HUB_URL}/${keys.calendar}`));
    expect(inQuery.status).toBe(401);
    expect(inPath.status).toBe(404);
  });

  it('every method without a key, before the MCP server sees it', async () => {
    const { app } = await startHub();
    for (const method of ['GET', 'DELETE', 'PUT', 'OPTIONS']) {
      const response = await app.fetch(new Request(HUB_URL, { method }));
      expect(response.status).toBe(401);
    }
  });

  it('a request from a web page, even with a good key', async () => {
    const { app, keys } = await startHub();
    const headers = { authorization: `Bearer ${keys.calendar}`, origin: 'https://example.com' };
    const response = await app.fetch(post(headers));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'forbidden' });
  });

  it('a body over the size limit', async () => {
    const { app, keys } = await startHub({ maxBodyBytes: 1024 });
    const big = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'whoami', arguments: { padding: 'x'.repeat(2048) } },
    });
    const response = await app.fetch(post({ authorization: `Bearer ${keys.calendar}` }, big));
    expect(response.status).toBe(413);
  });
});

describe('the MCP endpoint accepts', () => {
  it('a request with a registered key', async () => {
    const { app, keys } = await startHub();
    const response = await app.fetch(post({ authorization: `Bearer ${keys.calendar}` }));
    expect(response.status).toBe(200);
  });

  it('a listed web origin', async () => {
    const { app, keys } = await startHub({ allowedOrigins: ['https://owner.example'] });
    const headers = { authorization: `Bearer ${keys.calendar}`, origin: 'https://owner.example' };
    expect((await app.fetch(post(headers))).status).toBe(200);
  });
});

describe('other routes', () => {
  it('answers the health line without a key', async () => {
    const { app } = await startHub();
    const response = await app.fetch(new Request('http://hub.test/'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`${PRODUCT_NAME} ok`);
  });

  it('answers 404 for anything else', async () => {
    const { app, keys } = await startHub();
    for (const path of ['/mcp/', '/MCP', '/admin', '/mcp/extra']) {
      const response = await app.fetch(
        new Request(`http://hub.test${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${keys.calendar}` },
        }),
      );
      expect(response.status, path).toBe(404);
    }
  });
});

describe('botsInRuleFile', () => {
  it('reads each bot with its three facts', () => {
    expect(botsInRuleFile({ bots: BOTS, rules: [] })).toEqual(
      Object.entries(BOTS).map(([id, botFacts]) => ({ id, facts: botFacts })),
    );
  });

  it.each([
    ['no bots section', { rules: [] }],
    ['bots as a list', { bots: ['calendar'] }],
    [
      'a missing fact',
      { bots: { calendar: { reads_untrusted: true, holds_sensitive: false } }, rules: [] },
    ],
    [
      'a fact that is not true or false',
      { bots: { calendar: { ...facts, acts_outside: 'no' } }, rules: [] },
    ],
    ['an extra field', { bots: { calendar: { ...facts, admin: true } }, rules: [] }],
    ['a bad id', { bots: { 'Not A Name': facts }, rules: [] }],
    ['a rule that names an unknown bot', { bots: BOTS, rules: [{ from: 'nobody', to: 'finance', decision: 'allow' }] }],
    ['not a rule file', 'bots'],
  ])('throws on %s', (_name, rules) => {
    expect(() => botsInRuleFile(rules)).toThrow();
  });
});
