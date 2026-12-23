// The owner's log page (src/hub/owner-log.ts): what the hub decided, for an
// owner with only a phone. What must hold: only the owner, signed in, sees
// it; it reads one page, never the whole log; it says when a page was
// changed; and every name, topic and app name, which come from bots and apps,
// is escaped, with hidden characters written out.

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, SESSION_COOKIE } from '../src/hub/index';
import { OWNER_PATH } from '../src/hub/owner';
import { reasonInWords } from '../src/hub/approval-page';
import { LOG_PAGE_PATH, OWNER_LOG_PAGE } from '../src/hub/owner-log';
import { MemoryStore } from '../src/store/index';
import type { LogEntry, LogEvent } from '../src/store/index';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'http://hub.test';
const START = Date.parse('2026-12-18T10:00:00.000Z');

const decision = (n: number, more: Partial<Extract<LogEvent, { type: 'decision' }>> = {}): LogEvent => ({
  type: 'decision',
  at: new Date(START + n * 60_000).toISOString(),
  kind: 'message',
  from: 'duet',
  to: 'muse',
  topic: `topic-${String(n)}`,
  outcome: 'block',
  reasons: [{ code: 'no_rule' }],
  ...more,
});

async function world(events: LogEvent[] = []) {
  const store = new MemoryStore();
  const written: LogEntry[] = [];
  for (const event of events) written.push(await store.appendLog(event));
  let wholeReads = 0;
  const readLog = store.readLog.bind(store);
  store.readLog = () => {
    wholeReads += 1;
    return readLog();
  };
  const now = () => new Date(START);
  const app = createHub({ store, now, loadRules: () => ({}) });
  const fetch = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, init));
  const passkey = await softPasskey('hub.test');
  const link = await newEnrollLink(store, now());
  const post = (path: string, body: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const asked = (await (await post(`${link.path}/options`, {})).json()) as {
    options: { challenge: string; rp: { id?: string } };
  };
  const done = await post(link.path, { credential: await passkey.register(asked.options, ORIGIN) });
  const cookie = `${SESSION_COOKIE}=${/__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1] ?? ''}`;
  const page = async (query = '') => {
    const response = await fetch(`${LOG_PAGE_PATH}${query}`, { headers: { cookie } });
    return { status: response.status, headers: response.headers, html: await response.text() };
  };
  return { store, written, fetch, page, cookie, wholeReads: () => wholeReads };
}

describe('the owner log page', () => {
  it('sends anyone not signed in to sign in, and back', async () => {
    const { fetch } = await world([decision(1)]);
    const response = await fetch(LOG_PAGE_PATH);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${OWNER_PATH}/sign-in?next=${encodeURIComponent(LOG_PAGE_PATH)}`);
  });

  it('says each kind of entry in the hub’s words, newest first, with no script', async () => {
    const { page } = await world([
      decision(1),
      decision(2, { outcome: 'ask', reasons: [{ code: 'rule', rule: 0 }], message_id: 'm1' }),
      {
        type: 'approval',
        at: new Date(START + 3 * 60_000).toISOString(),
        kind: 'message',
        from: 'duet',
        to: 'muse',
        topic: 'topic-2',
        outcome: 'allow',
        reasons: [{ code: 'owner_allowed' }],
        message_id: 'm1',
      },
      {
        type: 'connection',
        at: new Date(START + 4 * 60_000).toISOString(),
        bot: 'duet',
        client: 'Claude',
        client_domain: 'claude.ai',
        redirect_host: 'claude.ai',
      },
    ]);
    const { status, headers, html } = await page();
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).toContain(
      '<p>Every entry up to here fits the chain from the very first one. A page cannot show whether newer entries were cut away.</p>',
    );
    expect(html).toContain(
      'A message from duet to muse on &quot;topic-1&quot;: it was blocked. <span class="hint">Entry 1</span></p>\n<ul><li>No rule covers it, and your rule file blocks what no rule covers.</li></ul>',
    );
    expect(html).toContain(
      'A message from duet to muse on &quot;topic-2&quot;: it was held for you. <span class="hint">Entry 2</span></p>\n<ul><li>It matched rule 1 of your rule file.</li></ul>',
    );
    expect(html).toContain('The message from duet to muse on &quot;topic-2&quot;: you allowed it.');
    expect(html).toContain(
      'An app connected as duet: &quot;Claude&quot;, from claude.ai. You were sent back to claude.ai.',
    );
    expect(html.indexOf('An app connected')).toBeLessThan(html.indexOf('topic-1'));
    expect(html).toContain('18 Dec 2026, 10:01 UTC');
    // What became of it stands first, before the time. What is no decision has no stamp.
    expect(html).toMatch(/<p class="at"><span class="stamp" data-state="ask">Held<\/span> <time/);
    expect(html).toMatch(/<p class="at"><time[^>]*>[^<]*<\/time><\/p>\n<p>An app connected/);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('Older');
  });

  it('shows an app’s own name as its words: escaped, hidden characters written out', async () => {
    const { page } = await world([
      {
        type: 'connection',
        at: new Date(START).toISOString(),
        bot: 'duet',
        client: '<img src=x onerror=alert(1)>Claude\u202e',
        client_domain: null,
        redirect_host: 'evil.example',
      },
    ]);
    const { html } = await page();
    expect(html).toContain('&quot;&lt;img src=x onerror=alert(1)&gt;Claude[U+202E]&quot;, a name the app gave itself.');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('\u202e');
  });

  it('reads one page at a time, never the whole log', async () => {
    const count = OWNER_LOG_PAGE * 2 + 5;
    const { page, wholeReads } = await world(Array.from({ length: count }, (_, i) => decision(i + 1)));
    const first = await page();
    expect(first.html).toContain(`topic-${String(count)}`);
    expect(first.html).not.toContain(`topic-${String(count - OWNER_LOG_PAGE)}&`);
    const older = /href="\/owner\/log\?before=(\d+)"/.exec(first.html)?.[1];
    expect(older).toBe(String(count - OWNER_LOG_PAGE + 1));
    const second = await page(`?before=${older ?? ''}`);
    expect(second.html).toContain(`topic-${String(count - OWNER_LOG_PAGE)}&`);
    expect(second.html).toContain(
      '<p>The entries on this page fit together. They lead on to the newer page you came from.</p>',
    );
    const last = await page('?before=6');
    expect(last.html).toContain('topic-1&');
    expect(last.html).not.toContain('Older');
    expect(wholeReads()).toBe(0);
    for (const bad of ['0', 'abc', '-1', '1.5', '99999999999999999']) {
      expect((await page(`?before=${bad}`)).status, bad).toBe(400);
    }
  });

  it('says so when a page of the log was changed', async () => {
    const { page, store, written } = await world([decision(1), decision(2), decision(3)]);
    const forged = written.map((entry) =>
      entry.seq === 2 ? { ...entry, event: decision(2, { outcome: 'allow', reasons: [] }) } : entry,
    );
    store.readLogBackward = () => Promise.resolve([...forged].reverse());
    const { html } = await page();
    expect(html).toContain('<p class="warn">This page of the log was changed or is missing entries, at entry 2.');
    expect(html).not.toContain('fits the chain');
  });

  it('says when an older page does not lead on to the newer one, though it fits together', async () => {
    const count = OWNER_LOG_PAGE * 2 + 5;
    const { page, store, written } = await world(Array.from({ length: count }, (_, i) => decision(i + 1)));
    // A whole older page rewritten, its hashes recomputed: it fits together, but no longer joins.
    const other = new MemoryStore();
    const rewritten: LogEntry[] = [];
    for (let n = 1; n <= count; n += 1)
      rewritten.push(await other.appendLog(decision(n, { outcome: 'allow', reasons: [] })));
    const before = count - OWNER_LOG_PAGE + 1;
    store.readLogBackward = ({ limit, before: below }) => {
      const real = written.filter((entry) => entry.seq < (below ?? Infinity) && entry.seq >= before);
      const forged = rewritten.filter((entry) => entry.seq < Math.min(below ?? Infinity, before));
      return Promise.resolve([...forged, ...real].reverse().slice(0, limit));
    };
    const { html } = await page(`?before=${String(before)}`);
    expect(html).toContain(
      '<p class="warn">The entries on this page fit together. But they do not lead on to the newer page you came from:',
    );
    expect(html).not.toContain('They lead on to');
  });

  it('says when nothing has happened yet, and links from the owner’s pages', async () => {
    const { page, fetch, cookie } = await world();
    expect((await page()).html).toContain('<p>Nothing has happened yet.</p>');
    for (const path of [OWNER_PATH, `${OWNER_PATH}/setup`]) {
      expect(await (await fetch(path, { headers: { cookie } })).text(), path).toContain(`href="${LOG_PAGE_PATH}"`);
    }
  });
});

describe('the words for a message no rule covers', () => {
  it('say what the rule file did with it: blocked, or asked the owner', () => {
    expect(reasonInWords({ code: 'no_rule' }, 'block')).toBe(
      'No rule covers it, and your rule file blocks what no rule covers.',
    );
    expect(reasonInWords({ code: 'no_rule' }, 'ask')).toBe(
      'No rule covers it, and your rule file says to ask you about it.',
    );
    expect(reasonInWords({ code: 'no_rule' })).toBe('No rule covers it.');
  });
});
