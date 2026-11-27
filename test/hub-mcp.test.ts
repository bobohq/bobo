// The MCP endpoint and its read-only tools, driven by simulated bots that use
// the MCP SDK's own client.

import { describe, expect, it } from 'vitest';

import { PRODUCT_NAME } from '../src/hub/brand';
import { generateKey } from '../src/hub/index';
import { BOTS, call, connect, startHub } from './helpers/hub';

describe('MCP endpoint', () => {
  it('lists its tools, each marked read-only', async () => {
    const { app, keys } = await startHub();
    const client = await connect(app, keys.calendar);
    const { tools } = await client.listTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
    expect(readOnly.map((tool) => tool.name)).toEqual(expect.arrayContaining(['whoami', 'list_peers']));
    expect(client.getServerVersion()?.name).toBe(PRODUCT_NAME);
  });

  it('speaks protocol 2026-07-28 and still serves a 2025 client', async () => {
    const { app, keys } = await startHub();
    const modern = await connect(app, keys.calendar, 'modern');
    expect(modern.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    const legacy = await connect(app, keys.calendar, 'legacy');
    expect((await call(legacy, 'whoami'))['id']).toBe('calendar');
  });

  it('keeps no session: a tool call works with no handshake before it', async () => {
    const { app, keys } = await startHub();
    const response = await app.fetch(
      new Request('http://hub.test/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${keys.finance}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'whoami', arguments: {} },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    expect(await response.text()).toContain('finance');
  });

  it('does not connect a client without a key, or with a wrong one', async () => {
    const { app } = await startHub();
    await expect(connect(app, undefined)).rejects.toThrow();
    await expect(connect(app, generateKey())).rejects.toThrow();
  });
});

describe('whoami', () => {
  it('tells each bot who its key says it is', async () => {
    const { app, keys } = await startHub();
    for (const id of ['calendar', 'finance', 'whatsapp'] as const) {
      const client = await connect(app, keys[id]);
      expect(await call(client, 'whoami')).toEqual({ hub: PRODUCT_NAME, id, facts: BOTS[id] });
    }
  });

  it('ignores a name the caller supplies', async () => {
    const { app, keys } = await startHub();
    const client = await connect(app, keys.calendar);
    const result = await client.callTool({
      name: 'whoami',
      arguments: { id: 'finance', bot: 'finance', from: 'finance' },
    });
    expect(JSON.stringify(result)).not.toContain('"id":"finance"');
    expect(JSON.stringify(result)).toContain('calendar');
  });
});

describe('list_peers', () => {
  const rules = {
    bots: BOTS,
    rules: [
      { from: 'calendar', to: 'finance', topics: ['budget-check', 'budget-left'], decision: 'allow' },
      { from: 'calendar', to: 'whatsapp', topics: ['scheduling'], decision: 'ask' },
      { from: 'whatsapp', to: 'finance', decision: 'ask' },
      { from: 'whatsapp', to: 'finance', topics: ['budget-left'], decision: 'block' },
      { from: 'finance', to: 'calendar', topics: ['spending'], decision: 'block' },
    ],
  };

  it('shows a bot the peers and topics its rules open', async () => {
    const { app, keys } = await startHub({ loadRules: () => rules });
    const client = await connect(app, keys.calendar);
    expect(await call(client, 'list_peers')).toEqual({
      peers: [
        { bot: 'finance', topics: ['budget-check', 'budget-left'], any_topic: false },
        { bot: 'whatsapp', topics: ['scheduling'], any_topic: false },
      ],
    });
  });

  it('shows a rule that covers every topic, and leaves out a topic that is blocked', async () => {
    const { app, keys } = await startHub({ loadRules: () => rules });
    const client = await connect(app, keys.whatsapp);
    expect(await call(client, 'list_peers')).toEqual({
      peers: [{ bot: 'finance', topics: [], any_topic: true }],
    });
  });

  it('shows nothing to a bot whose only rule blocks, not even that other bots exist', async () => {
    const { app, keys } = await startHub({ loadRules: () => rules });
    const client = await connect(app, keys.finance);
    expect(await call(client, 'list_peers')).toEqual({ peers: [] });
  });

  it('reads the rules afresh on every call', async () => {
    let current: unknown = { bots: BOTS, rules: [] };
    const { app, keys } = await startHub({ loadRules: () => current });
    const client = await connect(app, keys.calendar);
    expect(await call(client, 'list_peers')).toEqual({ peers: [] });
    current = rules;
    expect(await call(client, 'list_peers')).toMatchObject({ peers: [{ bot: 'finance' }, {}] });
  });

  it.each([
    [
      'the rules cannot be loaded',
      () => {
        throw new Error('boom');
      },
    ],
    ['the rule file is not a rule file', () => 'nonsense'],
    ['the rule file has an unknown field', () => ({ ...rules, admin: true })],
    ['the rule file does not list the caller', () => ({ bots: { finance: BOTS.finance }, rules: [] })],
  ])('shows nothing when %s', async (_name, loadRules) => {
    const { app, keys } = await startHub({ loadRules });
    const client = await connect(app, keys.calendar);
    expect(await call(client, 'list_peers')).toEqual({ peers: [] });
  });

  it('accepts rules that load late', async () => {
    const { app, keys } = await startHub({ loadRules: () => Promise.resolve(rules) });
    const client = await connect(app, keys.whatsapp);
    expect(await call(client, 'list_peers')).toEqual({
      peers: [{ bot: 'finance', topics: [], any_topic: true }],
    });
  });

  it('changes nothing: no message and no log entry', async () => {
    const { app, keys, store } = await startHub({ loadRules: () => rules });
    const client = await connect(app, keys.calendar);
    await call(client, 'list_peers');
    expect(await store.readLog()).toEqual([]);
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
  });
});
