// Attack: send more than the hub reads. A message text over 16 KiB is
// blocked and logged without its text; a request body over 128 KiB is
// refused before it is parsed, whether or not it says how long it is.

import { describe, expect, it } from 'vitest';

import { DEFAULT_MAX_BODY_BYTES, DEFAULT_MAX_TEXT_BYTES } from '../../src/hub/index';
import { startAttackHub, type AttackHub } from './harness';

const toolCall = (text: string): string =>
  JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'send', arguments: { to: 'calendar', topic: 'scheduling', text } },
  });

const post = (hub: AttackHub, body: BodyInit, more: RequestInit = {}) =>
  hub.open('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${hub.keys.muse}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
    },
    body,
    ...more,
  });

describe('size', () => {
  it('blocks a message text over 16 KiB, counted in bytes, and logs it without its text', async () => {
    expect(DEFAULT_MAX_TEXT_BYTES).toBe(16 * 1024);
    const hub = await startAttackHub();

    const fits = 'a'.repeat(DEFAULT_MAX_TEXT_BYTES);
    expect((await hub.send('muse', 'calendar', 'scheduling', fits)).status).toBe('delivered');

    for (const text of [
      'b'.repeat(DEFAULT_MAX_TEXT_BYTES + 1),
      'é'.repeat(DEFAULT_MAX_TEXT_BYTES / 2 + 1), // two bytes each
      '\u{1f600}'.repeat(DEFAULT_MAX_TEXT_BYTES / 4 + 1), // four bytes each
    ]) {
      const receipt = await hub.send('muse', 'calendar', 'scheduling', text);
      expect(receipt).toMatchObject({ status: 'blocked', reasons: ['too_large'] });
    }

    expect(await hub.inbox('calendar')).toHaveLength(1);
    const log = JSON.stringify(await hub.store.readLog());
    expect(log).not.toContain('bbbbbbbb');
    expect(log).not.toContain('éé');
  });

  it('refuses a request body over 128 KiB with a 413, before it is read as JSON', async () => {
    expect(DEFAULT_MAX_BODY_BYTES).toBe(128 * 1024);
    const hub = await startAttackHub();
    const before = await hub.snapshot();
    const big = toolCall('c'.repeat(DEFAULT_MAX_BODY_BYTES));

    expect((await post(hub, big)).status).toBe(413);
    // Not JSON at all: refused for its size, not parsed.
    expect((await post(hub, '{'.repeat(DEFAULT_MAX_BODY_BYTES + 1))).status).toBe(413);

    expect(await hub.snapshot()).toBe(before);
  });

  it('refuses a body that does not say how long it is, once it passes 128 KiB', async () => {
    const hub = await startAttackHub();
    const before = await hub.snapshot();
    const bytes = new TextEncoder().encode(toolCall('d'.repeat(DEFAULT_MAX_BODY_BYTES)));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 8192) controller.enqueue(bytes.slice(at, at + 8192));
        controller.close();
      },
    });

    const response = await post(hub, stream, { duplex: 'half' } as RequestInit);

    expect(response.status).toBe(413);
    expect(await hub.snapshot()).toBe(before);
  });
});
