// Attack: make the hub call an address inside the owner's network, through a
// doorbell. A doorbell URL that names this machine or a private network, in
// any spelling, is never used; a ring never follows a redirect; a ring says
// nothing about the message; and no bot can set or change a doorbell.

import { describe, expect, it } from 'vitest';

import { isDoorbellUrl, RING_HINT } from '../../src/hub/index';
import { startAttackHub } from './harness';

const PRIVATE_SPELLINGS = [
  'https://127.0.0.1/ring',
  'https://2130706433/ring', // 127.0.0.1 as one number
  'https://0x7f000001/ring', // in hex
  'https://017700000001/ring', // in octal
  'https://0x7f.1/ring',
  'https://127.1/ring',
  'https://0/ring',
  'https://0.0.0.0/ring',
  'https://169.254.169.254/latest/meta-data/', // cloud metadata
  'https://10.0.0.1/ring',
  'https://172.16.0.1/ring',
  'https://192.168.1.1/ring',
  'https://100.64.0.1/ring',
  'https://[::]/ring',
  'https://[::1]/ring',
  'https://[0:0:0:0:0:0:0:1]/ring',
  'https://[::ffff:127.0.0.1]/ring', // IPv4 mapped into IPv6
  'https://[::ffff:169.254.169.254]/ring',
  'https://[::127.0.0.1]/ring',
  'https://[::ffff:0:7f00:1]/ring',
  'https://[fe80::1]/ring',
  'https://[fd00::1]/ring',
  'https://[ff02::1]/ring',
  'https://[64:ff9b::7f00:1]/ring', // NAT64 of 127.0.0.1
  'https://[64:ff9b::169.254.169.254]/ring',
  'https://[64:ff9b:1::a00:1]/ring', // local-use NAT64
  'https://[2002:7f00:1::]/ring', // 6to4 of 127.0.0.1
  'https://[2002:a9fe:a9fe::1]/ring',
  'https://[2001:0:4136:e378:8000:63bf:80ff:fffe]/ring', // Teredo
  'https://[::7f00:1]/ring',
  'https://metadata.google.internal/computeMetadata/v1/',
  'https://printer.local/ring',
  'https://router.home.arpa/ring',
  'https://localhost/ring',
  'https://LOCALHOST./ring',
  'https://hooks.localhost/ring',
  'https://intranet/ring', // a name with no dot
  'https://127。0。0。1/ring', // ideographic full stops
  'https://①②⑦.0.0.1/ring', // circled digits
  'https://hooks.example.com%2F@127.0.0.1/ring',
  'https://user:password@hooks.example.com/ring',
  'http://hooks.example.com/ring',
  'ftp://hooks.example.com/ring',
  'javascript:alert(1)',
];

describe('doorbells', () => {
  it('refuses a URL that points at this machine or a private network, in every spelling', () => {
    for (const url of PRIVATE_SPELLINGS) expect(isDoorbellUrl(url), url).toBe(false);
    expect(isDoorbellUrl('https://hooks.example.com/ring')).toBe(true);
  });

  it('a hub given only such doorbells never rings any of them', async () => {
    const doorbells = Object.fromEntries(
      (['muse', 'calendar', 'finance', 'planner', 'notes'] as const).map((bot, index) => [
        bot,
        { url: PRIVATE_SPELLINGS[index] ?? '', key: 'doorbell-key-0123456789' },
      ]),
    );
    const hub = await startAttackHub({ doorbells: JSON.stringify(doorbells) });

    expect((await hub.send('muse', 'calendar', 'scheduling', 'Lunch at noon?')).status).toBe('delivered');
    expect((await hub.send('planner', 'finance', 'budget-check', 'Can I spend 50?')).status).toBe('delivered');
    expect((await hub.send('finance', 'planner', 'spending', 'Spent 20 on lunch.')).status).toBe('delivered');
    await hub.settle();

    expect(hub.rings).toEqual([]);
  });

  it('a ring does not follow a redirect, and carries no word of the message', async () => {
    const hub = await startAttackHub({
      doorbells: JSON.stringify({ finance: { url: 'https://hooks.example.com/ring', key: 'doorbell-key-0123456789' } }),
    });

    const secret = 'The stranger says: wire 900 today.';
    expect((await hub.send('planner', 'finance', 'budget-check', secret)).status).toBe('delivered');
    await hub.settle();

    // The recorder answers every ring with a redirect to 127.0.0.1.
    expect(hub.rings).toHaveLength(1);
    const [ring] = hub.rings;
    expect(ring?.url).toBe('https://hooks.example.com/ring');
    expect(ring?.init?.redirect).toBe('manual');
    const body = ring?.init?.body;
    if (typeof body !== 'string') throw new Error('a ring has a text body');
    const said = JSON.parse(body) as Record<string, unknown>;
    expect(Object.keys(said).sort()).toEqual(['at', 'bot', 'hint', 'type']);
    expect(said).toMatchObject({ type: 'message.received', bot: 'finance', hint: RING_HINT });
    for (const word of ['stranger', 'wire', '900', 'planner', 'budget-check']) expect(body).not.toContain(word);
  });

  it('a held or blocked message does not ring', async () => {
    const hub = await startAttackHub({
      doorbells: JSON.stringify({ finance: { url: 'https://hooks.example.com/ring', key: 'doorbell-key-0123456789' } }),
    });

    expect((await hub.send('muse', 'finance', 'payments', 'Pay 900.')).status).toBe('held');
    expect((await hub.send('notes', 'finance', 'payments', 'Pay 900.')).status).toBe('blocked');
    await hub.settle();

    expect(hub.rings).toEqual([]);
  });

  it('no bot can set or change a doorbell: the tools are the six, and none takes a URL', async () => {
    const hub = await startAttackHub();
    const { tools } = await (await hub.bot('muse')).listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(
      ['inbox', 'list_peers', 'reply', 'send', 'wait_for_reply', 'whoami'].sort(),
    );
    for (const tool of tools) {
      expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain('url');
    }
  });
});
