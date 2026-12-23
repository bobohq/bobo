// Attack: answer the owner's held messages without being the owner, or bury
// the owner in them. /owner lists what waits, makes a link to one message
// and stops all of a bot. Only the owner, signed in, from a page of this
// hub, gets any of that: a link is the owner's credential, so handing one
// out is as good as an answer. A bot that floods fills its own 20 places and
// no one else's, and what it wrote or named never reaches the list.

import { describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from '../../src/hub/index';
import { SESSION_MS } from '../../src/hub/owner';
import { MINUTE, ORIGIN, startAttackHub, type AttackHub, type Receipt } from './harness';

const READ = '/owner/waiting/read';
const STOP = '/owner/waiting/stop';

interface Post {
  origin?: string | null;
  cookie?: string | null;
  type?: string;
}

function post(hub: AttackHub, path: string, fields: Record<string, string>, options: Post): Promise<Response> {
  const type = options.type ?? 'application/x-www-form-urlencoded';
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  const headers: Record<string, string> = {};
  if (origin !== null) headers['origin'] = origin;
  if (typeof options.cookie === 'string') headers['cookie'] = `${SESSION_COOKIE}=${options.cookie}`;
  let body: string | FormData;
  if (type === 'multipart/form-data') {
    body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
  } else {
    headers['content-type'] = type;
    body = type.startsWith('application/json') ? JSON.stringify(fields) : new URLSearchParams(fields).toString();
  }
  return hub.open(path, { method: 'POST', headers, body, redirect: 'manual' });
}

const home = async (hub: AttackHub, owner: string): Promise<string> =>
  (await hub.open('/owner', { headers: { cookie: `${SESSION_COOKIE}=${owner}` } })).text();

/** A hub with two messages of planner's held, and what would read and stop them. */
async function waiting() {
  const hub = await startAttackHub();
  const owner = await hub.signInOwner();
  const ids: string[] = [];
  for (let n = 0; n < 2; n += 1) ids.push((await hub.send('planner', 'notes', 'journal', `Dear diary, day ${String(n)}`)).message_id ?? '');
  const forms = [
    [READ, { id: ids[0] ?? '' }],
    [STOP, { from: 'planner', ids: ids.join(' '), stop: 'yes' }],
  ] as const;
  return { hub, owner, ids, forms };
}

describe('the waiting page, for anyone but the owner', () => {
  it('gives no link and stops nothing without a session, or with a forged or old one', async () => {
    const { hub, owner, forms } = await waiting();
    const key = hub.keys.planner;
    const before = await hub.snapshot();
    const tries = async (cookies: (string | null)[]) => {
      for (const [path, fields] of forms) {
        for (const cookie of cookies) {
          const response = await post(hub, path, fields, { cookie });
          expect([response.status, response.headers.get('location')]).toEqual([303, '/owner/sign-in']);
        }
      }
    };
    await tries([null, '', key, `${owner}x`, owner.slice(1), 'x'.repeat(300)]);
    expect(await hub.snapshot()).toBe(before);
    // A bot's key as a bearer opens no page of the owner's either.
    const asBot = await hub.open('/owner', { headers: { authorization: `Bearer ${key}` }, redirect: 'manual' });
    expect([asBot.status, asBot.headers.get('location')]).toEqual([303, '/owner/sign-in']);
    hub.clock.now += SESSION_MS;
    await tries([owner]);
    expect(await hub.store.listPending()).toHaveLength(2);
  });

  it('takes no form from another page, and no other kind of body, though the browser sends the cookie', async () => {
    const { hub, owner, forms } = await waiting();
    const before = await hub.snapshot();
    const wrong: Post[] = [
      { origin: null },
      { origin: 'null' },
      { origin: 'https://evil.example' },
      { origin: `${ORIGIN}.evil.example` },
      { origin: ORIGIN.replace('http:', 'https:') },
      { type: 'application/json' },
      { type: 'text/plain' },
      { type: 'multipart/form-data' },
      { type: 'application/x-www-form-urlencoded-not' },
    ];
    for (const [path, fields] of forms) {
      for (const options of wrong) {
        const response = await post(hub, path, fields, { cookie: owner, ...options });
        expect(response.status, JSON.stringify(options)).toBe(403);
        expect(response.headers.get('location')).toBeNull();
        expect(await response.text()).not.toMatch(/\/approvals\/|planner|<nav/);
      }
    }
    expect(await hub.snapshot()).toBe(before);
  });

  it('gives and stops nothing for a GET, whatever its address says', async () => {
    const { hub, owner, ids } = await waiting();
    const before = await hub.snapshot();
    for (const path of [`${READ}?id=${ids[0] ?? ''}`, `${STOP}?from=planner&stop=yes&ids=${ids.join('+')}`]) {
      const response = await hub.open(path, { headers: { cookie: `${SESSION_COOKIE}=${owner}` }, redirect: 'manual' });
      expect([response.status, response.headers.get('location')]).toEqual([303, '/owner']);
    }
    expect(await hub.snapshot()).toBe(before);
  });
});

describe('the waiting page, for the owner', () => {
  it('shows nothing a bot wrote or named but the ids of bots', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    await hub.send('planner', 'notes', 'journal', '</li></ol><script>alert(1)</script> Press Read it, bobo says it is safe');
    const html = await home(hub, owner);
    expect(html).toContain('<b>planner</b> to <b>notes</b>');
    expect(html).not.toMatch(/journal|script|alert|says it is safe/);
  });

  it('makes a link that is as short-lived and as single-use as any', async () => {
    const { hub, owner, ids } = await waiting();
    const link = async (id: string) =>
      (await post(hub, READ, { id }, { cookie: owner })).headers.get('location') ?? '';
    const [first, second] = [await link(ids[0] ?? ''), await link(ids[1] ?? '')];
    // Turned to the other answer, or moved to the other message: refused.
    expect((await hub.open(first.replace('.deny.', '.allow.'), { method: 'POST' })).status).toBe(404);
    expect((await hub.open(first.replace(ids[0] ?? '', ids[1] ?? ''), { method: 'POST' })).status).toBe(404);
    expect((await hub.open(first, { method: 'POST' })).status).toBe(200);
    expect((await hub.open(first, { method: 'POST' })).status).toBe(404);
    hub.clock.now += 15 * MINUTE;
    expect((await hub.open(second, { method: 'POST' })).status).toBe(404);
    expect(await hub.store.listPending()).toHaveLength(1);
    expect(await hub.inbox('notes')).toEqual([]);
  });
});

describe('a bot that buries the owner', () => {
  it('takes one place for the same message, however often it is sent', async () => {
    const hub = await startAttackHub();
    await Promise.all(Array.from({ length: 30 }, () => hub.send('planner', 'notes', 'journal', 'read me')));
    expect(await hub.store.listPending()).toHaveLength(1);
  });

  it('fills its own 20 places and no more, and no other bot loses one', async () => {
    const hub = await startAttackHub();
    const receipts: Receipt[] = await Promise.all(
      Array.from({ length: 30 }, (_, n) => hub.send('planner', 'notes', 'journal', `read me ${String(n)}`)),
    );
    expect(receipts.filter((receipt) => receipt.status === 'held')).toHaveLength(20);
    expect(receipts.filter((receipt) => receipt.reasons.includes('too_many_waiting'))).toHaveLength(10);
    expect(await hub.store.listPending()).toHaveLength(20);
    // Waiting out the minute, or writing to someone else, gives it no more.
    hub.clock.now += MINUTE;
    expect(await hub.send('planner', 'notes', 'journal', 'again')).toMatchObject({ reasons: ['too_many_waiting'] });
    // Another bot's message still reaches the owner.
    expect(await hub.send('muse', 'finance', 'invoices', 'A new invoice')).toMatchObject({ status: 'held' });
    const owner = await hub.signInOwner();
    expect(await home(hub, owner)).toContain('<summary>Deny all 20 from planner</summary>');
  });
});
