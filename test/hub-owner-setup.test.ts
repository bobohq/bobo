// The owner's setup page (src/hub/owner-setup.ts): keys and the rule file,
// from a phone, behind the passkey. What must hold: only the owner, signed in,
// from a page of this hub, can make a key or change the rules; a rule file
// with a problem never replaces the one in use, nor does one pasted beside
// rules that changed since; a key replaces an old one only when the owner
// says so, and is shown once.

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, SESSION_COOKIE } from '../src/hub/index';
import { identify, registerBot } from '../src/hub/keys';
import { OWNER_PATH } from '../src/hub/owner';
import { SETUP_PAGE_PATH } from '../src/hub/owner-setup';
import { parseRuleFile } from '../src/hub/rules';
import { MemoryStore } from '../src/store/index';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'http://hub.test';
const START = Date.parse('2026-12-18T10:00:00.000Z');

const RULES = `bots:
  duet:  { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
  muse:  { reads_untrusted: true,  holds_sensitive: true,  acts_outside: true }
rules:
  - { from: duet, to: muse, topics: [compare-quotes], decision: ask }
`;
const MORE = RULES.replace('decision: ask', 'decision: allow').replace(
  'rules:',
  '  calm:  { reads_untrusted: false, holds_sensitive: false, acts_outside: true }\nrules:',
);

function world(options: { canWrite?: boolean; text?: string | undefined } = {}) {
  const clock = { now: START };
  const now = () => new Date(clock.now);
  const store = new MemoryStore();
  const state = { text: 'text' in options ? options.text : RULES, writes: 0 };
  const app = createHub({
    store,
    now,
    loadRules: () => {
      const parsed = parseRuleFile(state.text ?? '');
      return parsed.ok ? parsed.rules : undefined;
    },
    readRulesText: () => state.text,
    ...(options.canWrite === false
      ? {}
      : {
          writeRules: (text: string) => {
            state.text = text;
            state.writes += 1;
          },
        }),
  });
  const fetch = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, init));

  const signIn = async (): Promise<string> => {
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
    const cookie = /__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1];
    if (cookie === undefined) throw new Error('no session');
    return `${SESSION_COOKIE}=${cookie}`;
  };

  const post = (
    path: string,
    fields: Record<string, string>,
    options: { cookie?: string; origin?: string | null; type?: string } = {},
  ) => {
    const headers = new Headers({ 'content-type': options.type ?? 'application/x-www-form-urlencoded' });
    if (options.origin !== null) headers.set('origin', options.origin ?? ORIGIN);
    if (options.cookie !== undefined) headers.set('cookie', options.cookie);
    return fetch(path, { method: 'POST', headers, body: new URLSearchParams(fields).toString() });
  };

  /** The page's fingerprint of the rule file in use. */
  const shown = async (cookie: string): Promise<string> => {
    const html = await (await fetch(SETUP_PAGE_PATH, { headers: { cookie } })).text();
    const value = /name="rules" value="([0-9a-f]{64})"/.exec(html)?.[1];
    if (value === undefined) throw new Error('the page has no fingerprint');
    return value;
  };

  return { store, state, clock, fetch, signIn, post, shown };
}

const keyOf = (html: string): string => {
  const key = /<pre>(bobo_[A-Za-z0-9_-]+)<\/pre>/.exec(html)?.[1];
  if (key === undefined) throw new Error('no key on the page');
  return key;
};

describe('the owner setup page', () => {
  it('sends the owner to sign in first, and back', async () => {
    const { fetch } = world();
    const response = await fetch(SETUP_PAGE_PATH);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${OWNER_PATH}/sign-in?next=${encodeURIComponent(SETUP_PAGE_PATH)}`);
  });

  it('shows the bots’ address, each bot with its key state, and the rule file, with no script', async () => {
    const { fetch, signIn, store } = world();
    await registerBot(store, {
      id: 'duet',
      facts: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
    });
    const cookie = await signIn();
    const response = await fetch(SETUP_PAGE_PATH, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self'");
    const html = await response.text();
    expect(html).toContain(`<pre>${ORIGIN}/mcp</pre>`);
    expect(html).toMatch(
      /<h3>duet<\/h3>\n<p>Has a key\.<\/p>[\s\S]*?name="replace" value="yes" required[\s\S]*?Make a new key/,
    );
    expect(html).toMatch(/<h3>muse<\/h3>\n<p>No key yet\.[\s\S]*?Make a key<\/button>/);
    expect(html).toContain('compare-quotes');
    // YAML keeps its indentation on a phone: monospace, scrolled sideways, never wrapped.
    expect(html).toContain('<textarea name="text" class="code" wrap="off"');
    expect(html).not.toContain('<script');
    // The signed-in page leads here.
    expect(await (await fetch(OWNER_PATH, { headers: { cookie } })).text()).toContain(`href="${SETUP_PAGE_PATH}"`);
  });

  it('makes a key once and shows it once; a second needs the owner to say the old one stops', async () => {
    const { post, signIn, store } = world();
    const cookie = await signIn();
    const made = await post(`${SETUP_PAGE_PATH}/key`, { bot: 'muse' }, { cookie });
    expect(made.status).toBe(200);
    expect(made.headers.get('cache-control')).toBe('no-store');
    const first = keyOf(await made.text());
    expect((await identify(store, first))?.id).toBe('muse');

    const unsaid = await post(`${SETUP_PAGE_PATH}/key`, { bot: 'muse' }, { cookie });
    expect(unsaid.status).toBe(400);
    expect(await unsaid.text()).toContain('Tick that the old key stops working');
    expect((await identify(store, first))?.id).toBe('muse');

    const second = keyOf(
      await (await post(`${SETUP_PAGE_PATH}/key`, { bot: 'muse', replace: 'yes' }, { cookie })).text(),
    );
    expect(second).not.toBe(first);
    expect(await identify(store, first)).toBeUndefined();
    expect((await identify(store, second))?.id).toBe('muse');
  });

  it('makes no key for a bot the rule file does not list', async () => {
    const { post, signIn, store } = world();
    const cookie = await signIn();
    for (const bot of ['nobody', '', '../duet', 'DUET']) {
      expect((await post(`${SETUP_PAGE_PATH}/key`, { bot }, { cookie })).status, bot).toBe(400);
    }
    expect(await store.listBots()).toEqual([]);
  });

  it('puts a pasted rule file in use and brings the bots’ facts along', async () => {
    const { post, signIn, shown, state, store } = world();
    await registerBot(store, {
      id: 'muse',
      facts: { reads_untrusted: true, holds_sensitive: true, acts_outside: true },
    });
    const cookie = await signIn();
    const changed = MORE.replace(
      'muse:  { reads_untrusted: true,  holds_sensitive: true,  acts_outside: true }',
      'muse:  { reads_untrusted: true,  holds_sensitive: false, acts_outside: true }',
    );
    const response = await post(`${SETUP_PAGE_PATH}/rules`, { text: changed, rules: await shown(cookie) }, { cookie });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<p>Your rule file is in use.</p>');
    expect(html).toContain('<h3>calm</h3>');
    expect(state.text).toBe(changed);
    expect(state.writes).toBe(1);
    expect((await store.getBot('muse'))?.facts.holds_sensitive).toBe(false);
  });

  it('keeps the file in use when the pasted one has a problem, and keeps the owner’s text', async () => {
    const { post, signIn, shown, state } = world();
    const cookie = await signIn();
    const broken = `${RULES}  - { from: duet, to: nobody, decision: allow }\n`;
    const response = await post(`${SETUP_PAGE_PATH}/rules`, { text: broken, rules: await shown(cookie) }, { cookie });
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toMatch(/<p class="warn">Not put in use: .*\bline \d+\b.*<\/p>/i);
    // A path in the repository is of no use on a phone.
    expect(html).not.toContain('docs/policy');
    // At the top, with the file right under it: the owner has nothing to look for.
    expect(html.indexOf('Not put in use')).toBeLessThan(html.indexOf('<h2'));
    expect(/<h2>([^<]+)</.exec(html)?.[1]).toBe('Your rule file');
    expect(html).toContain('to: nobody');
    expect(state.text).toBe(RULES);
    expect(state.writes).toBe(0);
  });

  it('puts nothing in use beside rules that changed since the page was made', async () => {
    const { post, signIn, shown, state } = world();
    const cookie = await signIn();
    const seen = await shown(cookie);
    state.text = `# the owner's own note\n${RULES}`;
    for (const rules of [seen, '', '0'.repeat(64)]) {
      const response = await post(`${SETUP_PAGE_PATH}/rules`, { text: MORE, rules }, { cookie });
      expect(response.status, rules).toBe(409);
      const html = await response.text();
      expect(html).toContain('Your rule file changed since you opened this page, so nothing was put in use.');
      expect(html).toContain('calm:');
      // The file in use now is shown beside the paste, to compare before a second try.
      expect(html).toContain('<summary>Your rule file now</summary>\n<pre># the owner&#39;s own note\n');
    }
    expect(state.writes).toBe(0);
    expect(state.text.startsWith("# the owner's own note\n")).toBe(true);
  });

  it('starts a hub with no rule file from a pasted one', async () => {
    const { post, signIn, shown, state, fetch } = world({ text: undefined });
    const cookie = await signIn();
    expect(await (await fetch(SETUP_PAGE_PATH, { headers: { cookie } })).text()).toContain('lists no bots yet');
    const response = await post(`${SETUP_PAGE_PATH}/rules`, { text: RULES, rules: await shown(cookie) }, { cookie });
    expect(response.status).toBe(200);
    expect(state.text).toBe(RULES);
  });

  it('shows the file but changes nothing where the hub cannot write it', async () => {
    const { post, signIn, fetch, state } = world({ canWrite: false });
    const cookie = await signIn();
    const html = await (await fetch(SETUP_PAGE_PATH, { headers: { cookie } })).text();
    expect(html).toContain('This hub reads its rule file from its own disk');
    expect(html).not.toContain('name="text"');
    expect((await post(`${SETUP_PAGE_PATH}/rules`, { text: MORE, rules: '' }, { cookie })).status).toBe(400);
    expect(state.text).toBe(RULES);
  });

  it('takes a form only from the owner, signed in, on a page of this hub', async () => {
    const { post, signIn, shown, state, store, clock } = world();
    const cookie = await signIn();
    const rules = await shown(cookie);
    const tries: [string, Record<string, string>][] = [
      [`${SETUP_PAGE_PATH}/rules`, { text: MORE, rules }],
      [`${SETUP_PAGE_PATH}/key`, { bot: 'muse' }],
    ];
    for (const [path, fields] of tries) {
      expect((await post(path, fields)).status, path).toBe(403);
      expect((await post(path, fields, { cookie: `${SESSION_COOKIE}=bobo_${'0'.repeat(64)}` })).status).toBe(403);
      for (const origin of [null, 'null', 'https://evil.example', `${ORIGIN}.evil.example`]) {
        expect((await post(path, fields, { cookie, origin })).status, `${path} ${String(origin)}`).toBe(403);
      }
      expect((await post(path, fields, { cookie, type: 'application/json' })).status).toBe(403);
    }
    clock.now += 61 * 60 * 1000;
    for (const [path, fields] of tries) expect((await post(path, fields, { cookie })).status).toBe(403);
    expect(state.writes).toBe(0);
    expect(await store.listBots()).toEqual([]);
  });

  it('puts in use a rule file near the largest that is read, pasted from a phone', async () => {
    const { post, signIn, shown, state } = world();
    const cookie = await signIn();
    // Braces, colons, spaces and line ends take three bytes each in a form.
    const note = '# { from: duet, to: muse, topics: [compare-quotes] } kept for later\n';
    const big = `${note.repeat(Math.floor((60 * 1024 - RULES.length) / note.length))}${RULES}`;
    expect(big.length).toBeGreaterThan(59 * 1024);
    const fields = { text: big, rules: await shown(cookie) };
    expect(new URLSearchParams(fields).toString().length).toBeGreaterThan(4 * 16 * 1024);
    const response = await post(`${SETUP_PAGE_PATH}/rules`, fields, { cookie });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<p>Your rule file is in use.</p>');
    expect(state.text).toBe(big);
  });

  it('answers a paste too large to read with the owner’s page and the reason, and nobody else with it', async () => {
    const { post, signIn, shown, state } = world();
    const cookie = await signIn();
    const rules = await shown(cookie);
    const reason = 'Not put in use: The rule file is larger than 64 KiB, the most that is read.';
    // Larger than is read, but small enough to come in: the rule file's own check says so.
    const large = `${'#'.repeat(65 * 1024)}\n${RULES}`;
    const read = await post(`${SETUP_PAGE_PATH}/rules`, { text: large, rules }, { cookie });
    expect(read.status).toBe(400);
    expect(await read.text()).toContain(reason);
    // Too large even to come in: the same page and reason, not an error in JSON.
    const huge = `${'{'.repeat(100 * 1024)}\n${RULES}`;
    const refused = await post(`${SETUP_PAGE_PATH}/rules`, { text: huge, rules }, { cookie });
    expect(refused.status).toBe(413);
    expect(refused.headers.get('content-type')).toContain('text/html');
    const html = await refused.text();
    expect(html).toContain(reason);
    expect(html).toContain('<h1>Your hub</h1>');
    // Anyone else learns nothing of the hub from it.
    for (const options of [{}, { cookie, origin: 'https://evil.example' }, { cookie, type: 'text/plain' }]) {
      const other = await post(`${SETUP_PAGE_PATH}/rules`, { text: huge, rules }, options);
      expect(other.status).toBe(400);
      const body = await other.text();
      expect(body).not.toContain('compare-quotes');
      expect(body).not.toContain('<h1>Your hub</h1>');
    }
    expect(state.writes).toBe(0);
    expect(state.text).toBe(RULES);
  });

  it('shows beside rules that changed since what the paste would change, and characters that cannot be seen', async () => {
    const { post, signIn, shown, state } = world();
    const cookie = await signIn();
    const seen = await shown(cookie);
    state.text = `# a note\u200b\n${RULES}`;
    const response = await post(`${SETUP_PAGE_PATH}/rules`, { text: MORE, rules: seen }, { cookie });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('<p class="warn">Yours lets more through than the file in use now.</p>');
    expect(html).toMatch(
      /<h3>Yours adds<\/h3>\n<ul>\n(<li>[^\n]*<\/li>\n)*<li>duet may send to muse on &quot;compare-quotes&quot;: it goes through\.<\/li>/,
    );
    expect(html).toContain(
      '<h3>Yours removes</h3>\n<ul>\n<li>duet may send to muse on &quot;compare-quotes&quot;: you say yes first.</li>',
    );
    expect(html).toContain('<pre># a note[U+200B]\n');
    expect(html).not.toContain('\u200b');
    // A paste that says what the file in use says is told so.
    const same = await post(`${SETUP_PAGE_PATH}/rules`, { text: RULES, rules: seen }, { cookie });
    expect(await same.text()).toContain('<p>Yours says the same as the file in use now.</p>');
    expect(state.writes).toBe(0);
  });
});
