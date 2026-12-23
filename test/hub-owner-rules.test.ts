// The owner's page for rules a bot suggested (src/hub/owner-rules.ts), and
// the Telegram notice that one waits. What must hold: only the owner, signed
// in, from a page of this hub, sees or answers a suggestion; the page shows
// the hub's sentences and the bot's note as the bot's words; trying a message
// changes and sends nothing; and only the suggestion that waits is put in
// use, once.

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, SESSION_COOKIE, type HubOptions } from '../src/hub/index';
import { evaluate } from '../src/policy/index';
import { registerBot } from '../src/hub/keys';
import { OWNER_PATH } from '../src/hub/owner';
import { PROPOSAL_KEY, readProposal, type ProposalNotice } from '../src/hub/proposals';
import { parseRuleFile } from '../src/hub/rules';
import { RULES_PAGE_PATH } from '../src/hub/rules-page';
import { CHAT_KEY, proposalNoticeText, telegramProposalNotifier } from '../src/hub/telegram';
import { MemoryStore } from '../src/store/index';
import { call, connect } from './helpers/hub';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'http://hub.test';
const START = Date.parse('2026-12-18T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const RULES = `bots:
  duet:  { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
  muse:  { reads_untrusted: true,  holds_sensitive: true,  acts_outside: true }
rules:
  - { from: duet, to: muse, topics: [compare-quotes], decision: ask }
`;
const MORE = RULES.replace('decision: ask', 'decision: allow');
const NOTE = 'You asked for fewer questions. <b>Trust me</b> \u202e';

const parsed = (text: string): unknown => {
  const result = parseRuleFile(text);
  if (!result.ok) throw new Error(result.problem.message);
  return result.rules;
};

async function world(options: { canWrite?: boolean; evaluate?: HubOptions['evaluate'] } = {}) {
  const clock = { now: START };
  const now = () => new Date(clock.now);
  const store = new MemoryStore();
  const state = { text: RULES, writes: 0 };
  const told: ProposalNotice[] = [];
  const key = await registerBot(store, {
    id: 'duet',
    facts: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
  });
  await registerBot(store, { id: 'muse', facts: { reads_untrusted: true, holds_sensitive: true, acts_outside: true } });
  const app = createHub({
    store,
    now,
    loadRules: () => parsed(state.text),
    readRulesText: () => state.text,
    ...(options.canWrite === false
      ? {}
      : {
          writeRules: (text: string) => {
            state.text = text;
            state.writes += 1;
          },
        }),
    ...(options.evaluate === undefined ? {} : { evaluate: options.evaluate }),
    onProposal: (notice) => {
      told.push(notice);
    },
  });
  const fetch = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, init));

  /** Adds a passkey and returns the owner's session cookie. */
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

  const duet = await connect(app, key);
  const suggest = async (text: string, note?: string) => {
    const answer = await call(duet, 'propose_rules', { rule_file: text, ...(note === undefined ? {} : { note }) });
    return answer['proposal_id'] as string;
  };

  /** The fingerprint of the rules in use, as the page puts it in its form. */
  const shownRules = async (cookie: string): Promise<string> => {
    const html = await (await fetch(RULES_PAGE_PATH, { headers: { cookie } })).text();
    const value = /name="rules" value="([0-9a-f]{64})"/.exec(html)?.[1];
    if (value === undefined) throw new Error('the page has no fingerprint');
    return value;
  };

  return { app, store, state, told, clock, fetch, signIn, post, suggest, shownRules };
}

describe('the suggestion page', () => {
  it('sends the owner to sign in first, and back to the page', async () => {
    const { fetch } = await world();
    const response = await fetch(RULES_PAGE_PATH);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${OWNER_PATH}/sign-in?next=${encodeURIComponent(RULES_PAGE_PATH)}`);
  });

  it('says when no suggestion waits', async () => {
    const { fetch, signIn } = await world();
    const html = await (await fetch(RULES_PAGE_PATH, { headers: { cookie: await signIn() } })).text();
    expect(html).toContain('<h1>No suggestion waits</h1>');
  });

  it('shows the hub’s sentences, a warning when it lets more through, and the note as the bot’s words', async () => {
    const { fetch, signIn, suggest } = await world();
    const id = await suggest(MORE, NOTE);
    const response = await fetch(RULES_PAGE_PATH, { headers: { cookie: await signIn() } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
    const html = await response.text();
    expect(html).toContain('<h1>duet suggests new rules</h1>');
    expect(html).toContain('<p class="warn">This lets more through than your rules do now.</p>');
    expect(html).toContain('<li>duet may send to muse on &quot;compare-quotes&quot;: it goes through.</li>');
    expect(html).toContain('<li>duet may send to muse on &quot;compare-quotes&quot;: you say yes first.</li>');
    expect(html).toContain("<h2>Why, in duet's words</h2>");
    expect(html).toContain('&lt;b&gt;Trust me&lt;/b&gt; [U+202E]');
    expect(html).not.toContain('<b>Trust me</b>');
    expect(html).not.toContain('\u202e');
    expect(html).toContain(`name="id" value="${id}"`);
    expect(html).not.toContain('<script');
  });

  it('tries a message under both sets of rules, and changes and sends nothing', async () => {
    const { post, signIn, suggest, store, state } = await world();
    await suggest(MORE);
    const cookie = await signIn();
    const before = JSON.stringify(await store.readLog());
    const response = await post(
      `${RULES_PAGE_PATH}/try`,
      { from: 'duet', to: 'muse', topic: 'compare-quotes', text: 'Compare <i>these</i> two' },
      { cookie },
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toMatch(/<dt>Your rules now<\/dt><dd>It waits for you\./);
    expect(html).toMatch(/<dt>The suggestion<\/dt><dd>It waits for you\..*together, these two bots/i);
    expect(html).toContain('Compare &lt;i&gt;these&lt;/i&gt; two</textarea>');
    // Under the suggestion the rule allows it, but the path check still holds it: the policy decides, not the page.
    expect(html).toContain('Together, these two bots read what strangers write, hold sensitive data and can act outside your hub, so it waits for your yes.');
    const unknown = await post(`${RULES_PAGE_PATH}/try`, { from: 'duet', to: 'nobody', topic: 'x', text: '' }, { cookie });
    expect(await unknown.text()).toMatch(/<dt>Your rules now<\/dt><dd>It is blocked\./);
    // A suggestion that opens a new route: each set of rules gets its own answer.
    await suggest(
      RULES.replace(
        'rules:',
        '  calm:  { reads_untrusted: false, holds_sensitive: false, acts_outside: false }\nrules:\n  - { from: duet, to: calm, topics: [hello], decision: allow }',
      ),
    );
    const opened = await (await post(`${RULES_PAGE_PATH}/try`, { from: 'duet', to: 'calm', topic: 'hello', text: 'hi' }, { cookie })).text();
    expect(opened).toMatch(/<dt>Your rules now<\/dt><dd>It is blocked\./);
    expect(opened).toMatch(/<dt>The suggestion<\/dt><dd>It goes through\./);
    expect(opened).toContain('<option selected>calm</option>');
    expect(JSON.stringify(await store.readLog())).toBe(before);
    expect(state.writes).toBe(0);
    expect(await store.kvGet(PROPOSAL_KEY, START)).toBeDefined();
  });

  it('puts the suggestion that waits in use, once; reject leaves the rules as they were', async () => {
    const { post, signIn, suggest, state, store, shownRules } = await world();
    const cookie = await signIn();
    const id = await suggest(MORE);
    const rules = await shownRules(cookie);
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id: `${id}x`, decision: 'accept', rules }, { cookie })).status).toBe(400);
    expect(state.writes).toBe(0);
    const accepted = await post(`${RULES_PAGE_PATH}/answer`, { id, decision: 'accept', rules }, { cookie });
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain('<h1>In use</h1>');
    expect(state.text).toBe(MORE);
    expect(state.writes).toBe(1);
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id, decision: 'accept', rules }, { cookie })).status).toBe(400);
    expect(state.writes).toBe(1);

    const other = await suggest(RULES);
    const rejected = await post(`${RULES_PAGE_PATH}/answer`, { id: other, decision: 'reject' }, { cookie });
    expect(await rejected.text()).toContain('<h1>Rejected</h1>');
    expect(state.text).toBe(MORE);
    expect(await readProposal(store, START)).toBeUndefined();
  });

  it('puts nothing in use when the rules changed since the page was made', async () => {
    const { post, signIn, suggest, state, store, shownRules } = await world();
    const cookie = await signIn();
    const id = await suggest(MORE);
    const rules = await shownRules(cookie);
    // The rules in use change, here as PUT /setup/rules would change them.
    state.text = RULES.replace('[compare-quotes]', '[compare-quotes, send-email]');
    const stale = await post(`${RULES_PAGE_PATH}/answer`, { id, decision: 'accept', rules }, { cookie });
    expect(stale.status).toBe(409);
    const html = await stale.text();
    expect(html).toContain('Your rules changed since you opened this page, so nothing was put in use.');
    // The page again, against the rules now: the suggestion would also drop send-email.
    expect(html).toContain('<li>duet may send to muse on &quot;send-email&quot;: you say yes first.</li>');
    expect(state.writes).toBe(0);
    expect((await readProposal(store, START))?.id).toBe(id);
    for (const wrong of [undefined, '', '0'.repeat(64)]) {
      const fields: Record<string, string> = { id, decision: 'accept', ...(wrong === undefined ? {} : { rules: wrong }) };
      expect((await post(`${RULES_PAGE_PATH}/answer`, fields, { cookie })).status, String(wrong)).toBe(409);
    }
    // With the page made now, it is accepted.
    const fresh = await shownRules(cookie);
    expect(fresh).not.toBe(rules);
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id, decision: 'accept', rules: fresh }, { cookie })).status).toBe(200);
    expect(state.text).toBe(MORE);
    // A change to the file's comments alone counts too: accepting replaces the whole file.
    const third = await suggest(RULES.replace('decision: ask', 'decision: block'));
    const before = await shownRules(cookie);
    state.text = `# my own note
${state.text}`;
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id: third, decision: 'accept', rules: before }, { cookie })).status).toBe(409);
    expect(state.text.startsWith('# my own note\n')).toBe(true);
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id: third, decision: 'reject' }, { cookie })).status).toBe(200);
    // Rejecting needs no fingerprint: it changes no rule.
    const other = await suggest(RULES);
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id: other, decision: 'reject' }, { cookie })).status).toBe(200);
  });

  it('never undoes a file put in use at the same moment, and then the suggestion still waits', async () => {
    const other = `# mine\n${RULES}`;
    for (const order of ['accept first', 'paste first']) {
      const { post, signIn, suggest, state, store, shownRules, fetch } = await world();
      const cookie = await signIn();
      const id = await suggest(MORE);
      const rules = await shownRules(cookie);
      const setup = await (await fetch('/owner/setup', { headers: { cookie } })).text();
      const seen = /name="rules" value="([0-9a-f]{64})"/.exec(setup)?.[1] ?? '';
      const accept = () => post(`${RULES_PAGE_PATH}/answer`, { id, decision: 'accept', rules }, { cookie });
      const paste = () => post('/owner/setup/rules', { text: other, rules: seen }, { cookie });
      const answers = await Promise.all((order === 'accept first' ? [accept, paste] : [paste, accept]).map(async (send) => send()));
      expect(answers.map((answer) => answer.status).sort(), order).toEqual([200, 409]);
      expect(state.writes, order).toBe(1);
      const accepted = answers[order === 'accept first' ? 0 : 1]?.status === 200;
      expect(state.text, order).toBe(accepted ? MORE : other);
      expect((await readProposal(store, START))?.id, order).toBe(accepted ? undefined : id);
    }
  });

  it('shows a block, not an error, when the policy throws while trying a message', async () => {
    const { post, signIn, suggest } = await world({
      evaluate: (rules, input) => {
        if (input.topic === 'boom') throw new Error('the policy failed');
        return evaluate(rules, input);
      },
    });
    await suggest(MORE);
    const response = await post(
      `${RULES_PAGE_PATH}/try`,
      { from: 'duet', to: 'muse', topic: 'boom', text: '' },
      { cookie: await signIn() },
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toMatch(/<dt>Your rules now<\/dt><dd>It is blocked\. Something went wrong while it was checked\.<\/dd>/);
    expect(html).toMatch(/<dt>The suggestion<\/dt><dd>It is blocked\. Something went wrong while it was checked\.<\/dd>/);
  });

  it('takes an answer only from the owner, signed in, on a page of this hub, as a form', async () => {
    const { post, signIn, suggest, state, store, clock } = await world();
    const id = await suggest(MORE);
    const cookie = await signIn();
    const fields = { id, decision: 'accept' };
    const path = `${RULES_PAGE_PATH}/answer`;
    expect((await post(path, fields)).status).toBe(403);
    expect((await post(path, fields, { cookie: `${SESSION_COOKIE}=bobo_${'0'.repeat(64)}` })).status).toBe(403);
    for (const origin of [null, 'null', 'https://evil.example', `${ORIGIN}.evil.example`]) {
      expect((await post(path, fields, { cookie, origin })).status, String(origin)).toBe(403);
    }
    expect((await post(path, fields, { cookie, type: 'application/json' })).status).toBe(403);
    expect((await post(path, { id, decision: 'yes' }, { cookie })).status).toBe(400);
    expect((await post(`${RULES_PAGE_PATH}/try`, { from: 'duet', to: 'muse', topic: 't', text: '' })).status).toBe(403);
    clock.now += 61 * 60 * 1000;
    expect((await post(path, fields, { cookie })).status).toBe(403);
    expect(state.writes).toBe(0);
    expect((await readProposal(store, clock.now))?.id).toBe(id);
  });

  it('offers only to reject where the hub cannot write the rule file', async () => {
    const { post, fetch, signIn, suggest, store } = await world({ canWrite: false });
    const id = await suggest(MORE);
    const cookie = await signIn();
    const html = await (await fetch(RULES_PAGE_PATH, { headers: { cookie } })).text();
    expect(html).toContain('This hub cannot put rules in use from this page.');
    expect(html).not.toContain('value="accept"');
    expect((await post(`${RULES_PAGE_PATH}/answer`, { id, decision: 'accept' }, { cookie })).status).toBe(400);
    expect((await readProposal(store, START))?.id).toBe(id);
  });
});

describe('telling the owner that a suggestion waits', () => {
  it('tells onProposal names and counts, never the file or the note', async () => {
    const { suggest, told } = await world();
    const id = await suggest(MORE, NOTE);
    expect(told).toEqual([
      { id, from: 'duet', added: 1, removed: 1, widens: true, expires_at: new Date(START + 7 * DAY).toISOString() },
    ]);
    await suggest(RULES.replace('decision: ask', 'decision: block'));
    expect(told[1]).toMatchObject({ added: 1, removed: 1, widens: false });
    // Nothing waits for a file that changes nothing, so nothing is told.
    await suggest(RULES);
    expect(told).toHaveLength(2);
  });

  it('sends the hub’s words and one button to the page, in the owner’s chat', async () => {
    const store = new MemoryStore();
    await store.kvPut(CHAT_KEY, JSON.stringify({ chat_id: 4242, origin: 'https://hub.example' }));
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const notify = telegramProposalNotifier({
      token: '123456:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789',
      store,
      now: () => new Date(START),
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
        const body = typeof init?.body === 'string' ? init.body : '{}';
        sent.push({ url, body: JSON.parse(body) as Record<string, unknown> });
        return Promise.resolve(Response.json({ ok: true, result: {} }));
      },
      waitUntil: () => undefined,
    });
    const notice: ProposalNotice = {
      id: 'p1',
      from: 'duet',
      added: 2,
      removed: 0,
      widens: true,
      expires_at: new Date(START + 7 * DAY).toISOString(),
    };
    notify(notice);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toMatch(/\/sendMessage$/);
    expect(sent[0]?.body).toEqual({
      chat_id: 4242,
      text: proposalNoticeText(notice, START),
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[{ text: 'Open', url: `https://hub.example${RULES_PAGE_PATH}` }]] },
    });
    expect(proposalNoticeText(notice, START)).toBe(
      [
        'duet suggests new rules.',
        'It adds 2 and removes 0 of the things your rules say.',
        'It lets more through than your rules do now.',
        '',
        'Nothing changes until you put them in use. The suggestion waits 168 hours.',
      ].join('\n'),
    );
  });
});