// Attack: change the hub from the owner's own pages without being the
// owner. /owner/setup puts a pasted rule file in use and makes bot keys;
// /owner/log shows what happened. Only the owner, signed in, from a page of
// this hub, sending its form, changes anything: everyone else gets one
// refusal and nothing written. A key is made only for a bot the rule file
// in use lists, and never replaces an old one silently. A pasted file with a
// problem, or one pasted beside a file that has changed since, never
// replaces the file in use. A file that exposes a bot takes effect at once,
// with no gap during the swap. The log page shows what bots and apps named
// as data, and says when its entries were changed.

import { describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from '../../src/hub/index';
import { SESSION_MS } from '../../src/hub/owner';
import { MAX_RULE_FILE_BYTES } from '../../src/hub/rules';
import type { ApprovalEvent, DecisionEvent, LogEntry } from '../../src/store/index';
import type { ConnectionEvent } from '../../src/store/types';
import { MemoryStore } from '../../src/store/index';
import { ORIGIN, RULES, startAttackHub, type AttackHub, type Receipt } from './harness';

const char = (code: number): string => String.fromCharCode(code);

interface Post {
  /** `null`: no Origin header. */
  origin?: string | null;
  /** `null`: no cookie. */
  cookie?: string | null;
  type?: string;
}

/** A POST to the owner's setup page, as its own forms send them unless told otherwise. */
function post(hub: AttackHub, path: string, fields: Record<string, string>, options: Post & { owner: string }) {
  const type = options.type ?? 'application/x-www-form-urlencoded';
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers['origin'] = origin;
  const cookie = options.cookie === undefined ? options.owner : options.cookie;
  if (cookie !== null) headers['cookie'] = `${SESSION_COOKIE}=${cookie}`;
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

const page = async (hub: AttackHub, owner: string, path = '/owner/setup'): Promise<Response> =>
  hub.open(path, { headers: { cookie: `${SESSION_COOKIE}=${owner}` }, redirect: 'manual' });

/** The fingerprint of the file in use, as the setup page's form carries it. Read, never worked out. */
async function fingerprint(hub: AttackHub, owner: string): Promise<string> {
  const html = await (await page(hub, owner)).text();
  const value = /<input type="hidden" name="rules" value="([^"]+)">/.exec(html)?.[1];
  expect(value, 'the page carries a fingerprint').toBeTruthy();
  return value ?? '';
}

/** Whether a key opens /mcp. */
async function opens(hub: AttackHub, key: string): Promise<boolean> {
  const response = await hub.open('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  return response.status === 200;
}

/** The key a key page shows, once. */
const keyOf = (html: string): string | undefined =>
  /<h1>A key for [^<]+<\/h1>\s*<p class="warn">[^<]*<\/p>\s*<pre>([^<]+)<\/pre>/.exec(html)?.[1];

/** Everything the hub keeps but its rate counters and sessions. */
async function kept(hub: AttackHub): Promise<string> {
  const entries = await hub.store.kvList('', hub.clock.now, { limit: 1000 });
  return JSON.stringify([
    await hub.snapshot(),
    entries.filter((entry) => !entry.key.startsWith('rate:') && !entry.key.startsWith('owner:session:')),
  ]);
}

/** RULES with one more route: muse reaches planner freely, so strangers' words reach planner. */
const EXPOSING = RULES.replace(
  'rules:\n',
  'rules:\n  - { from: muse, to: planner, topics: [chat], decision: allow }\n',
);

describe('the owner’s setup page: who may change anything', () => {
  it('refuses anyone but the owner, signed in, on a page of this hub, sending its form', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const rules = await fingerprint(hub, owner);
    const before = await kept(hub);
    const asks: [string, Record<string, string>][] = [
      ['/owner/setup/rules', { text: EXPOSING, rules }],
      ['/owner/setup/key', { bot: 'finance', replace: 'yes' }],
      ['/owner/setup/name', { bot: 'muse', name: 'Trusted', rules }],
    ];
    const refusals: [string, Post][] = [
      ['no session', { cookie: null }],
      ['a forged cookie', { cookie: 'A'.repeat(43) }],
      ['an empty cookie', { cookie: '' }],
      ['no Origin', { origin: null }],
      ['Origin "null"', { origin: 'null' }],
      ['a foreign origin', { origin: 'https://evil.example' }],
      ['a suffix lookalike', { origin: `${ORIGIN}.evil.example` }],
      ['another scheme', { origin: ORIGIN.replace('http:', 'https:') }],
      ['another port', { origin: `${ORIGIN}:8787` }],
      ['JSON', { type: 'application/json' }],
      ['plain text', { type: 'text/plain' }],
      ['a multipart form', { type: 'multipart/form-data' }],
    ];
    for (const [path, fields] of asks) {
      for (const [what, options] of refusals) {
        const response = await post(hub, path, fields, { ...options, owner });
        expect(response.status, `${path}: ${what}`).toBe(403);
        const html = await response.text();
        expect(html, `${path}: ${what}`).toContain('That did not work');
        expect(keyOf(html), `${path}: ${what}`).toBeUndefined();
      }
    }
    expect(await kept(hub)).toBe(before);

    // An hour on, the session has ended: the same forms are refused.
    hub.clock.now += SESSION_MS + 1;
    for (const [path, fields] of asks) {
      expect((await post(hub, path, fields, { owner })).status, `${path}: an expired session`).toBe(403);
    }
    expect(hub.rules()).toBe(RULES);
    expect(await opens(hub, hub.keys.finance)).toBe(true);
  });

  it('refuses a form too large to read, before reading it', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const rules = await fingerprint(hub, owner);
    const huge = `${RULES}#${'x'.repeat(4 * MAX_RULE_FILE_BYTES)}`;
    const response = await post(hub, '/owner/setup/rules', { text: huge, rules }, { owner });
    // Refused unread: the owner gets the page back with the reason, and nothing changes.
    expect(response.status).toBe(413);
    expect(await response.text()).toContain('Not put in use: The rule file is larger than');
    expect(hub.rules()).toBe(RULES);
  });
});

describe('the owner’s setup page: keys', () => {
  it('makes a key only for a bot the rule file in use lists, under its exact name', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const before = await kept(hub);
    const odd = [
      'stranger',
      'owner',
      'Finance',
      'FINANCE',
      ' finance',
      'finance ',
      `finance${char(0x200b)}`,
      `fi${char(0x202e)}nance`,
      'finance/../muse',
      '../finance',
      'finance%2fmuse',
      'finance/key',
      'finance,muse',
      '__proto__',
      'constructor',
      '',
    ];
    for (const bot of odd) {
      const response = await post(hub, '/owner/setup/key', { bot, replace: 'yes' }, { owner });
      expect(response.status, JSON.stringify(bot)).toBe(400);
      expect(keyOf(await response.text()), JSON.stringify(bot)).toBeUndefined();
    }
    // No bot field at all, or two of them with an unlisted one first.
    for (const body of ['replace=yes', 'bot=stranger&bot=finance&replace=yes']) {
      const response = await hub.open('/owner/setup/key', {
        method: 'POST',
        headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${owner}`, 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
      expect(response.status, body).toBe(400);
    }
    expect(await kept(hub)).toBe(before);
    for (const name of ['finance', 'muse'] as const) expect(await opens(hub, hub.keys[name])).toBe(true);

    // A bot taken out of the rule file gets no key here either, though it had one.
    const without = [
      'bots:',
      '  muse:    { reads_untrusted: true,  holds_sensitive: false, acts_outside: true }',
      '  finance: { reads_untrusted: false, holds_sensitive: true,  acts_outside: true }',
      'rules:',
      '  - { from: muse, to: finance, decision: allow }',
      '',
    ].join('\n');
    expect((await hub.setup('/setup/rules', { method: 'PUT', body: without })).status).toBe(200);
    const removed = await post(hub, '/owner/setup/key', { bot: 'notes', replace: 'yes' }, { owner });
    expect(removed.status).toBe(400);
    expect(keyOf(await removed.text())).toBeUndefined();
  });

  it('never replaces a key without the owner saying the old one stops working', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const before = await kept(hub);
    for (const replace of [undefined, '', 'no', 'YES', 'Yes', 'on', 'true', '1', 'yes ', ' yes']) {
      const fields: Record<string, string> = { bot: 'finance', ...(replace === undefined ? {} : { replace }) };
      const response = await post(hub, '/owner/setup/key', fields, { owner });
      expect(response.status, String(replace)).toBe(400);
      const html = await response.text();
      expect(keyOf(html), String(replace)).toBeUndefined();
      expect(html).toContain('finance has a key. Tick that the old key stops working to make a new one.');
    }
    expect(await kept(hub)).toBe(before);
    expect(await opens(hub, hub.keys.finance)).toBe(true);

    // Said: the new key works, the old one stops, and the page is not kept.
    const made = await post(hub, '/owner/setup/key', { bot: 'finance', replace: 'yes' }, { owner });
    expect(made.status).toBe(200);
    expect(made.headers.get('cache-control')).toContain('no-store');
    const key = keyOf(await made.text()) ?? '';
    expect(key).not.toBe('');
    expect(await opens(hub, key)).toBe(true);
    expect(await opens(hub, hub.keys.finance)).toBe(false);
    // Shown once: the setup page never shows it again.
    expect(await (await page(hub, owner)).text()).not.toContain(key);
  });
});

describe('the owner’s setup page: the rule file', () => {
  it('never puts a file with a problem in use, and shows the paste as data', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const rules = await fingerprint(hub, owner);
    const before = await kept(hub);
    const broken = [
      '',
      'bots: [',
      `${RULES}---\nbots: {}\nrules: []\n`,
      RULES.replace('rules:\n', 'rules:\n  - &a { from: muse, to: finance, decision: allow }\n  - *a\n'),
      RULES.replace('muse:     { reads_untrusted: true,', 'muse:     { reads_untrusted: no,'),
      RULES.replace('rules:\n', 'rules:\n  - { from: muse, to: nobody, decision: allow }\n'),
      `</textarea><script>alert(1)</script>${char(0x202e)}`,
    ];
    for (const text of broken) {
      const response = await post(hub, '/owner/setup/rules', { text, rules }, { owner });
      expect(response.status, text.slice(0, 40)).toBe(400);
      const html = await response.text();
      expect(html, text.slice(0, 40)).toContain('Not put in use:');
      expect(html).not.toContain('</textarea><script>');
      expect(html).not.toContain('<script>alert(1)');
    }
    // A file over the size limit is refused too, and changes nothing.
    const over = await post(hub, '/owner/setup/rules', { text: `${RULES}${'#'.repeat(MAX_RULE_FILE_BYTES)}`, rules }, { owner });
    expect(over.status).toBe(400);
    expect(await kept(hub)).toBe(before);
    expect(hub.rules()).toBe(RULES);
  });

  it('never replaces a file that changed since the page was made, without showing both', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const seen = await fingerprint(hub, owner);
    const before = await kept(hub);

    // No fingerprint, an empty one, a forged one: 409, nothing written.
    for (const rules of [undefined, '', seen.replace(/.$/, (last) => (last === '0' ? '1' : '0')), '0'.repeat(64), seen.toUpperCase()]) {
      const fields: Record<string, string> = { text: EXPOSING, ...(rules === undefined ? {} : { rules }) };
      const response = await post(hub, '/owner/setup/rules', fields, { owner });
      expect(response.status, String(rules)).toBe(409);
      expect(await response.text()).toContain('Your rule file changed since you opened this page, so nothing was put in use.');
    }
    expect(await kept(hub)).toBe(before);
    expect(hub.rules()).toBe(RULES);

    // Setup changes the file after the page was made. Even a comment counts:
    // the fingerprint is of the text.
    const changed = `${RULES}# changed through setup\n`;
    expect((await hub.setup('/setup/rules', { method: 'PUT', body: changed })).status).toBe(200);
    const afterSetup = await kept(hub);
    const stale = await post(hub, '/owner/setup/rules', { text: EXPOSING, rules: seen }, { owner });
    expect(stale.status).toBe(409);
    const html = await stale.text();
    expect(await kept(hub)).toBe(afterSetup);
    expect(hub.rules()).toBe(changed);
    // The 409 page keeps the paste in the box, shows the file in use beside
    // it, and carries the fingerprint of the file in use now.
    expect(html).toContain('# changed through setup');
    expect(html).toContain('<summary>Your rule file now</summary>');
    const fresh = /<input type="hidden" name="rules" value="([^"]+)">/.exec(html)?.[1] ?? '';
    expect(fresh).not.toBe(seen);
    expect(fresh).toBe(await fingerprint(hub, owner));

    // By design, the owner who submits again, after that warning, replaces
    // the newer file with the paste.
    expect((await post(hub, '/owner/setup/rules', { text: EXPOSING, rules: fresh }, { owner })).status).toBe(200);
    expect(hub.rules()).toBe(EXPOSING);
  });

  it('a file that exposes a bot takes effect at once, with no gap during the swap', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const ask = () => hub.send('planner', 'finance', 'budget-check', 'Can I spend 50?');
    // Before: planner reads no strangers' words, and its yes-or-no question goes through.
    expect((await ask()).status).toBe('delivered');

    const rules = await fingerprint(hub, owner);
    const sends: Promise<Receipt>[] = [];
    const swap = post(hub, '/owner/setup/rules', { text: EXPOSING, rules }, { owner });
    for (let n = 0; n < 8; n += 1) sends.push(ask());
    const [swapped, ...during] = await Promise.all([swap, ...sends]);
    expect(swapped.status).toBe(200);
    expect(hub.rules()).toBe(EXPOSING);
    // During the swap each question met the old rules or the new ones, never
    // neither: delivered as before, or held by the path check as now.
    for (const receipt of during) {
      if (receipt.status === 'delivered') continue;
      expect(receipt.status).toBe('held');
      expect(receipt.reasons).toContain('path_check');
    }
    // After: muse reaches planner freely, so planner counts as reading
    // strangers' words, and the same question waits for the owner.
    for (let n = 0; n < 3; n += 1) {
      const after = await ask();
      expect(after.status).toBe('held');
      expect(after.reasons).toContain('path_check');
    }
  });
});

const AT = '2027-01-04T09:00:00.000Z';
const decision = (over: Partial<DecisionEvent> = {}): DecisionEvent => ({
  type: 'decision',
  at: AT,
  kind: 'message',
  from: 'muse',
  to: 'finance',
  topic: 'payments',
  outcome: 'ask',
  reasons: [{ code: 'path_check' }],
  ...over,
});

describe('the owner’s log page', () => {
  it('shows nothing to anyone but the owner', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    await hub.store.appendLog(decision({ topic: 'secret-topic-9x' }));
    for (const cookie of [null, 'A'.repeat(43), '']) {
      const response = await hub.open('/owner/log', {
        headers: cookie === null ? {} : { cookie: `${SESSION_COOKIE}=${cookie}` },
        redirect: 'manual',
      });
      expect(response.status, String(cookie)).toBe(303);
      expect(response.headers.get('location')).toBe('/owner/sign-in?next=%2Fowner%2Flog');
      expect(await response.text()).not.toContain('secret-topic-9x');
    }
    expect((await page(hub, owner, '/owner/log')).status).toBe(200);
    hub.clock.now += SESSION_MS + 1;
    const expired = await page(hub, owner, '/owner/log');
    expect(expired.status).toBe(303);
    expect(await expired.text()).not.toContain('secret-topic-9x');
  });

  it('takes only a plain entry number before which to read, and never echoes what it was given', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    for (let n = 0; n < 3; n += 1) await hub.store.appendLog(decision());
    const refused = [
      '0', '-1', '+1', '01', '1.5', '1e3', '0x10', 'abc', '%201', '1%20', '', '9'.repeat(17),
      '9007199254740992', '<script>alert(1)</script>', '%00', '%E2%80%AE1',
    ];
    for (const before of refused) {
      const response = await page(hub, owner, `/owner/log?before=${before}`);
      expect(response.status, before).toBe(400);
      const html = await response.text();
      expect(html).not.toContain('<script>alert(1)');
      expect(html).not.toContain('Every entry');
    }
    for (const before of ['1', '2', '4', '9007199254740991', '2&before=abc']) {
      const response = await page(hub, owner, `/owner/log?before=${before}`);
      expect(response.status, before).toBe(200);
    }
  });

  it('shows what bots and apps named as data, with hidden characters written out', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const hidden = `${char(0x202e)}evil${char(0x200b)}`;
    const html = `<script>alert(1)</script><img src=x onerror=alert(2)>`;
    await hub.store.appendLog(decision({ from: `muse${html}`, to: `finance${hidden}`, topic: `pay${html}${hidden}` }));
    const approval: ApprovalEvent = {
      type: 'approval',
      at: AT,
      kind: 'message',
      from: `muse${hidden}`,
      to: `finance${html}`,
      topic: `topic${html}`,
      outcome: 'allow',
      reasons: [],
      message_id: 'm-1',
    };
    await hub.store.appendLog(approval);
    const connection: ConnectionEvent = {
      type: 'connection',
      at: AT,
      bot: `muse${hidden}`,
      client: `</p>${html}finance${hidden}`,
      client_domain: `evil.example${html}`,
      redirect_host: `bot.example${hidden}`,
    };
    await hub.store.appendLog(connection);

    const response = await page(hub, owner, '/owner/log');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy') ?? '').toContain("default-src 'none'");
    const shown = await response.text();
    for (const raw of ['<script>', '<img', '</p><script>', char(0x202e), char(0x200b)]) {
      expect(shown, JSON.stringify(raw)).not.toContain(raw);
    }
    expect(shown).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(shown).toContain('[U+202E]evil[U+200B]');
    expect(shown).toContain('Every entry up to here fits the chain from the very first one.');
  });

  it('says when its entries were changed, and when an older page does not join the newer one', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const written: LogEntry[] = [];
    for (let n = 0; n < 30; n += 1) written.push(await hub.store.appendLog(decision({ topic: `t-${String(n + 1)}` })));
    const real = hub.store.readLogBackward.bind(hub.store);

    // One entry's outcome rewritten in storage, its hash left alone.
    hub.store.readLogBackward = async (asked) =>
      (await real(asked)).map((entry) =>
        entry.seq === 28 ? { ...entry, event: { ...entry.event, outcome: 'allow', reasons: [] } as DecisionEvent } : entry,
      );
    let html = await (await page(hub, owner, '/owner/log')).text();
    expect(html).toContain('This page of the log was changed or is missing entries, at entry 28.');
    expect(html).not.toContain('fit together');

    // One entry taken out of the middle.
    hub.store.readLogBackward = async (asked) => (await real(asked)).filter((entry) => entry.seq !== 20);
    html = await (await page(hub, owner, '/owner/log')).text();
    expect(html).toContain('This page of the log was changed or is missing entries');

    // The older page rewritten whole, its hashes worked out again: it fits
    // together, but does not lead on to the newer page.
    const other = new MemoryStore();
    const forged: LogEntry[] = [];
    for (let n = 0; n < 30; n += 1) forged.push(await other.appendLog(decision({ outcome: 'allow', reasons: [], topic: `t-${String(n + 1)}` })));
    const newest = written.at(-25)?.seq ?? 6;
    hub.store.readLogBackward = ({ limit, before }) => {
      const mixed = [...forged.filter((entry) => entry.seq < newest), ...written.filter((entry) => entry.seq >= newest)];
      return Promise.resolve(mixed.filter((entry) => entry.seq < (before ?? Infinity)).reverse().slice(0, limit));
    };
    html = await (await page(hub, owner, `/owner/log?before=${String(newest)}`)).text();
    expect(html).toContain('But they do not lead on to the newer page you came from');
    hub.store.readLogBackward = real;
    html = await (await page(hub, owner, `/owner/log?before=${String(newest)}`)).text();
    expect(html).toContain('They lead on to the newer page you came from.');
  });
});
