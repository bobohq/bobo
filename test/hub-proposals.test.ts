// The rules helper. A bot that reads no strangers' words may read the rules
// and suggest new ones; nothing a bot sends changes them. The owner reads
// what would change in the hub's own sentences, and only the owner's accept
// puts a suggestion in use.

import { describe, expect, it } from 'vitest';

import { compareRuleFiles, describeRuleFile } from '../src/policy/index';
import { createHub, registerBot } from '../src/hub/index';
import type { Caller } from '../src/hub/keys';
import {
  MAX_NOTE_BYTES,
  PROPOSAL_KEY,
  PROPOSAL_MS,
  propose,
  readProposal,
  takeProposal,
  type ProposalDeps,
} from '../src/hub/proposals';
import { MAX_RULE_FILE_BYTES, parseRuleFile } from '../src/hub/rules';
import { createSetup } from '../src/hub/setup';
import { MemoryStore, SqlStore, type Store } from '../src/store/index';
import { call, connect } from './helpers/hub';
import { openSqlite } from './helpers/sqlite';

const START = Date.parse('2026-12-17T10:00:00.000Z');
const SETUP_TOKEN = 'owner-setup-token-0123456789abcdef-0123456789';

const RULES = `bots:
  duet:  { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
  muse:  { reads_untrusted: true,  holds_sensitive: true,  acts_outside: true }
  grok:  { reads_untrusted: true,  holds_sensitive: true,  acts_outside: true }
rules:
  - from: duet
    to: [muse, grok]
    topics: [compare-quotes, post-update]
    decision: ask
never_leaves:
  muse: [card_number, id_number]
`;

const parsed = (text: string): unknown => {
  const result = parseRuleFile(text);
  if (!result.ok) throw new Error(result.problem.message);
  return result.rules;
};

const texts = (statements: { text: string }[]): string[] => statements.map((s) => s.text);

describe('a rule file in plain words', () => {
  it('says one thing per sender, receiver and topic, each in the hub’s own sentence', () => {
    expect(texts(describeRuleFile(parsed(RULES)))).toEqual([
      "duet: reads no strangers' words, holds nothing sensitive, does not act outside.",
      "muse: reads strangers' words, holds something sensitive, acts outside.",
      "grok: reads strangers' words, holds something sensitive, acts outside.",
      'duet may send to muse on "compare-quotes": you say yes first.',
      'duet may send to muse on "post-update": you say yes first.',
      'duet may send to grok on "compare-quotes": you say yes first.',
      'duet may send to grok on "post-update": you say yes first.',
      'A card number never leaves muse.',
      'An ID number never leaves muse.',
      'A message between two listed bots that no rule covers is blocked.',
    ]);
  });

  it('names the answer shape, the daily allowance, any topic and the default', () => {
    const file = parsed(`bots:
  a: { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
  b: { reads_untrusted: false, holds_sensitive: true, acts_outside: false }
rules:
  - { from: a, to: b, topics: [budget], answer: yes-no, decision: allow, without_approval: { per_day: 5 } }
  - { from: b, to: a, decision: block }
defaults: { unlisted_pair: ask }
`);
    expect(texts(describeRuleFile(file)).slice(2)).toEqual([
      'a may send to b on "budget": it goes through. The answer can only be yes or no. Up to 5 a day pass without asking you.',
      'b may send to a on any topic: it is blocked.',
      'A message between two listed bots that no rule covers waits for you.',
    ]);
  });
});

describe('what changes between two rule files', () => {
  const base = parsed(RULES);

  it('shows only what changed, and nothing for the same rules written another way', () => {
    const reordered = parsed(`# the same rules, written another way
never_leaves: { muse: [id_number, card_number] }
rules:
  - { from: [duet], to: grok, topics: [post-update, compare-quotes], decision: ask }
  - { from: duet, to: muse, topics: [post-update, compare-quotes], decision: ask }
bots:
  grok: { reads_untrusted: true, holds_sensitive: true, acts_outside: true }
  muse: { reads_untrusted: true, holds_sensitive: true, acts_outside: true }
  duet: { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
`);
    expect(compareRuleFiles(base, reordered)).toEqual({ added: [], removed: [], widens: false, warnings: [] });

    const oneTopicMore = parsed(RULES.replace('[compare-quotes, post-update]', '[compare-quotes, post-update, send-email]'));
    const changes = compareRuleFiles(base, oneTopicMore);
    expect(texts(changes.added)).toEqual([
      'duet may send to muse on "send-email": you say yes first.',
      'duet may send to grok on "send-email": you say yes first.',
    ]);
    expect(changes.removed).toEqual([]);
    expect(changes.widens).toBe(true);
  });

  it('says whether a change lets more through', () => {
    const widens = (text: string) => compareRuleFiles(base, parsed(text)).widens;
    // Lets more through.
    expect(widens(RULES.replace('decision: ask', 'decision: allow'))).toBe(true);
    expect(widens(RULES.replace('  muse: [card_number, id_number]', '  muse: [card_number]'))).toBe(true);
    expect(widens(RULES.replace("muse:  { reads_untrusted: true", "muse:  { reads_untrusted: false"))).toBe(true);
    expect(widens(`${RULES}defaults: { unlisted_pair: ask }\n`)).toBe(true);
    // Lets less through.
    expect(widens(RULES.replace('decision: ask', 'decision: block'))).toBe(false);
    expect(widens(RULES.replace('[card_number, id_number]', '[card_number, id_number, bank_account]'))).toBe(false);
  });

  it('compares with nothing when there is no rule file, or one that cannot be read', () => {
    for (const before of [undefined, { bots: 'broken' }]) {
      const changes = compareRuleFiles(before, base);
      expect(changes.removed).toEqual([]);
      expect(changes.added).toHaveLength(10);
      expect(changes.widens).toBe(true);
    }
  });

  it('refuses to describe a file the check refuses', () => {
    expect(() => compareRuleFiles(base, { bots: {}, rules: [{ from: 'x', to: 'y', decision: 'allow' }] })).toThrow();
  });
});

const adapters: [string, () => Store][] = [
  ['memory', () => new MemoryStore()],
  ['sql', () => new SqlStore(openSqlite())],
];

const DUET: Caller = { id: 'duet', facts: { reads_untrusted: false, holds_sensitive: false, acts_outside: false } };
const MUSE: Caller = { id: 'muse', facts: { reads_untrusted: true, holds_sensitive: true, acts_outside: true } };

for (const [name, make] of adapters) {
  describe(`suggesting rules, in the ${name} store`, () => {
    const deps = (store: Store, clock = { now: START }, rules: unknown = parsed(RULES)): ProposalDeps => {
      let n = 0;
      return { store, loadRules: () => rules, now: () => new Date(clock.now), newId: () => `p${String(++n)}` };
    };
    const MORE = RULES.replace('[compare-quotes, post-update]', '[compare-quotes, post-update, send-email]');

    it('keeps a suggestion for the owner, with the hub’s sentences, and puts nothing in use', async () => {
      const store = make();
      const result = await propose(deps(store), DUET, MORE, 'You asked me to email the agent.');
      expect(result).toMatchObject({ status: 'waiting_for_owner', proposal_id: 'p1' });
      if (result.status !== 'waiting_for_owner') return;
      expect(texts(result.changes.added)).toHaveLength(2);
      expect(await readProposal(store, START)).toEqual({
        id: 'p1',
        from: 'duet',
        at: new Date(START).toISOString(),
        expires_at: new Date(START + PROPOSAL_MS).toISOString(),
        text: MORE,
        note: 'You asked me to email the agent.',
      });
      expect(await readProposal(store, START + PROPOSAL_MS)).toBeUndefined();
    });

    it('refuses a bot that reads strangers, by its credential or by the rule file', async () => {
      const store = make();
      expect(await propose(deps(store), MUSE, MORE, undefined)).toEqual({ status: 'refused', reason: 'reads_untrusted' });
      // The file says yes, the credential says no: refused.
      const keySaysUntrusted: Caller = { id: 'duet', facts: { ...DUET.facts, reads_untrusted: true } };
      expect(await propose(deps(store), keySaysUntrusted, MORE, undefined)).toEqual({ status: 'refused', reason: 'reads_untrusted' });
      // The credential says no, the file says yes: refused.
      const fileSaysUntrusted = parsed(RULES.replace("duet:  { reads_untrusted: false", "duet:  { reads_untrusted: true"));
      expect(await propose(deps(store, { now: START }, fileSaysUntrusted), DUET, MORE, undefined)).toEqual({
        status: 'refused',
        reason: 'reads_untrusted',
      });
      // A bot the file does not list: refused.
      expect(await propose(deps(store), { ...DUET, id: 'stranger' }, MORE, undefined)).toMatchObject({ status: 'refused' });
      // No rule file at all: refused.
      const none: ProposalDeps = { ...deps(store), loadRules: () => { throw new Error('no rule file yet'); } };
      expect(await propose(none, DUET, MORE, undefined)).toMatchObject({ status: 'refused' });
      expect(await store.kvGet(PROPOSAL_KEY, START)).toBeUndefined();
    });

    it('says what is wrong with a file it cannot read, with the line', async () => {
      const store = make();
      const result = await propose(deps(store), DUET, RULES.replace('to: [muse, grok]', 'to: [muse, nobody]'), undefined);
      expect(result).toMatchObject({ status: 'invalid', problem: { kind: 'schema' } });
      expect(await propose(deps(store), DUET, 'rules: [', undefined)).toMatchObject({ status: 'invalid', problem: { kind: 'syntax', line: 1 } });
      expect(await store.kvGet(PROPOSAL_KEY, START)).toBeUndefined();
    });

    it('keeps nothing for the same rules, or for a file or note over the limit', async () => {
      const store = make();
      expect(await propose(deps(store), DUET, RULES, undefined)).toEqual({ status: 'unchanged' });
      expect(await propose(deps(store), DUET, MORE + '#'.repeat(MAX_RULE_FILE_BYTES), undefined)).toEqual({ status: 'refused', reason: 'too_large' });
      expect(await propose(deps(store), DUET, MORE, 'x'.repeat(MAX_NOTE_BYTES + 1))).toEqual({ status: 'refused', reason: 'too_large' });
      expect(await store.kvGet(PROPOSAL_KEY, START)).toBeUndefined();
    });

    it('keeps one suggestion: a new one replaces it, and only the waiting one can be taken, once', async () => {
      const store = make();
      const d = deps(store);
      await propose(d, DUET, MORE, undefined);
      await propose(d, DUET, RULES.replace('decision: ask', 'decision: block'), undefined);
      expect((await readProposal(store, START))?.id).toBe('p2');
      expect(await takeProposal(store, 'p1', START)).toBeUndefined();
      expect((await readProposal(store, START))?.id).toBe('p2');
      const both = await Promise.all([takeProposal(store, 'p2', START), takeProposal(store, 'p2', START)]);
      expect(both.filter((taken) => taken !== undefined)).toHaveLength(1);
      expect(await readProposal(store, START)).toBeUndefined();
    });
  });
}

describe('the tools a bot gets', () => {
  async function hub() {
    const store = new MemoryStore();
    const rules = parsed(RULES);
    const keys = {
      duet: await registerBot(store, { id: 'duet', facts: DUET.facts }),
      muse: await registerBot(store, { id: 'muse', facts: MUSE.facts }),
    };
    const app = createHub({ store, loadRules: () => rules, readRulesText: () => RULES, now: () => new Date(START) });
    return { store, keys, app };
  }

  it('gives get_rules and propose_rules only to a bot that reads no strangers', async () => {
    const { app, keys } = await hub();
    const names = async (key: string) => (await (await connect(app, key)).listTools()).tools.map((t) => t.name);
    expect(await names(keys.duet)).toEqual(['whoami', 'list_peers', 'send', 'inbox', 'wait_for_reply', 'reply', 'get_rules', 'propose_rules']);
    expect(await names(keys.muse)).toEqual(['whoami', 'list_peers', 'send', 'inbox', 'wait_for_reply', 'reply']);
  });

  it('gives them to no bot that strangers’ words reach through another bot', async () => {
    // web reads strangers and holds nothing, so it may send duet free text
    // without the owner: the path check counts duet as reading strangers
    // too, and so does this.
    const store = new MemoryStore();
    const text = RULES.replace(
      'rules:',
      '  web:   { reads_untrusted: true,  holds_sensitive: false, acts_outside: false }\nrules:\n  - { from: web, to: duet, topics: [tips], decision: allow }',
    );
    const rules = parsed(text);
    const key = await registerBot(store, { id: 'duet', facts: DUET.facts });
    const app = createHub({ store, loadRules: () => rules, readRulesText: () => text, now: () => new Date(START) });
    const duet = await connect(app, key);
    expect((await duet.listTools()).tools.map((t) => t.name)).not.toContain('get_rules');
    expect((await duet.listTools()).tools.map((t) => t.name)).not.toContain('propose_rules');
    expect(await propose({ store, loadRules: () => rules, now: () => new Date(START), newId: () => 'x' }, DUET, RULES, undefined)).toEqual({
      status: 'refused',
      reason: 'reads_untrusted',
    });
    // An answer shape narrows what comes back, and the owner's approval carries nothing: duet is not reached.
    for (const safe of [text.replace('topics: [tips], decision: allow', 'topics: [tips], decision: ask')]) {
      const narrowed = parsed(safe);
      const fine = createHub({ store, loadRules: () => narrowed, now: () => new Date(START) });
      expect((await (await connect(fine, key)).listTools()).tools.map((t) => t.name)).toContain('propose_rules');
    }
  });

  it('get_rules returns the file as written and the hub’s sentences, and changes nothing', async () => {
    const { app, keys, store } = await hub();
    const before = JSON.stringify(await store.kvList('', START, { limit: 100 }));
    const got = await call(await connect(app, keys.duet), 'get_rules');
    expect(got['status']).toBe('ok');
    expect(got['rule_file']).toBe(RULES);
    expect(got['statements']).toEqual(texts(describeRuleFile(parsed(RULES))));
    expect(JSON.stringify(await store.kvList('', START, { limit: 100 }))).toBe(before);
  });

  it('propose_rules answers with the hub’s sentences, and the rules in use stay as they were', async () => {
    const { app, keys, store } = await hub();
    const duet = await connect(app, keys.duet);
    const more = RULES.replace('decision: ask', 'decision: allow');
    const answer = await call(duet, 'propose_rules', { rule_file: more, note: 'Fewer questions for you.' });
    expect(answer).toMatchObject({ status: 'waiting_for_owner', lets_more_through: true });
    expect(answer['added']).toContain('duet may send to muse on "compare-quotes": it goes through.');
    expect(answer['removed']).toContain('duet may send to muse on "compare-quotes": you say yes first.');
    expect((await readProposal(store, START))?.note).toBe('Fewer questions for you.');
    // The rules in use are unchanged.
    expect((await call(duet, 'get_rules'))['rule_file']).toBe(RULES);
    expect(await call(duet, 'propose_rules', { rule_file: 'rules: [' })).toMatchObject({ status: 'invalid', problem: { kind: 'syntax' } });
  });

  it('counts a suggestion against the bot’s rate limits', async () => {
    const store = new MemoryStore();
    const key = await registerBot(store, { id: 'duet', facts: DUET.facts });
    const app = createHub({
      store,
      loadRules: () => parsed(RULES),
      now: () => new Date(START),
      rateLimits: {
        botPerMinute: { name: 'bot-minute', max: 2, windowMs: 60_000 },
        botPerHour: { name: 'bot-hour', max: 100, windowMs: 3_600_000 },
        openPerAddress: { name: 'open-address', max: 20, windowMs: 600_000 },
        openPerHub: { name: 'open-hub', max: 200, windowMs: 3_600_000 },
      },
    });
    const duet = await connect(app, key);
    const more = RULES.replace('decision: ask', 'decision: block');
    expect((await call(duet, 'propose_rules', { rule_file: more }))['status']).toBe('waiting_for_owner');
    expect((await call(duet, 'propose_rules', { rule_file: more }))['status']).toBe('waiting_for_owner');
    expect(await call(duet, 'propose_rules', { rule_file: more })).toEqual({ status: 'refused', reason: 'rate_limited' });
  });
});

describe('the owner accepts or rejects a suggestion', () => {
  function owner(initial = RULES) {
    const store = new MemoryStore();
    let text: string | undefined = initial;
    let writes = 0;
    const app = createSetup({
      store,
      token: SETUP_TOKEN,
      readRules: () => text,
      writeRules: (next) => {
        text = next;
        writes += 1;
      },
      now: () => new Date(START),
    });
    const request = async (path: string, method = 'GET', body?: string) => {
      const response = await app.fetch(
        new Request(`https://hub.test${path}`, {
          method,
          headers: { authorization: `Bearer ${SETUP_TOKEN}` },
          ...(body === undefined ? {} : { body }),
        }),
      );
      return { status: response.status, raw: await response.clone().text(), body: (await response.json()) as Record<string, unknown> };
    };
    const suggest = async (next: string, note?: string) => {
      let n = 0;
      const deps: ProposalDeps = { store, loadRules: () => parsed(text ?? ''), now: () => new Date(START), newId: () => `s${String(++n)}${String(Math.random()).slice(2, 8)}` };
      const result = await propose(deps, DUET, next, note);
      if (result.status !== 'waiting_for_owner') throw new Error(result.status);
      return result.proposal_id;
    };
    return { store, request, suggest, rules: () => text, writes: () => writes };
  }
  const MORE = RULES.replace('[compare-quotes, post-update]', '[compare-quotes, post-update, send-email]');

  it('shows the suggestion in the hub’s sentences, with the bot’s note as data', async () => {
    const o = owner();
    expect((await o.request('/setup/rules/proposal')).body).toEqual({ proposal: null });
    const id = await o.suggest(MORE, 'Trust me ‮');
    const shown = await o.request('/setup/rules/proposal');
    expect(shown.body['proposal']).toMatchObject({
      id,
      from: 'duet',
      added: [
        'duet may send to muse on "send-email": you say yes first.',
        'duet may send to grok on "send-email": you say yes first.',
      ],
      removed: [],
      lets_more_through: true,
      note: 'Trust me ‮',
      rule_file: MORE,
    });
    // A character that turns text around is written out, for a terminal.
    expect(shown.raw).toContain('\\u202e');
    expect(shown.raw).not.toContain('‮');
  });

  it('accept puts the suggested file in use, once; reject drops it', async () => {
    const o = owner();
    const id = await o.suggest(MORE);
    expect((await o.request(`/setup/rules/proposal/wrong-${id}/accept`, 'POST')).status).toBe(404);
    expect(o.rules()).toBe(RULES);
    const accepted = await o.request(`/setup/rules/proposal/${id}/accept`, 'POST');
    expect(accepted).toMatchObject({ status: 200, body: { ok: true, accepted: id } });
    expect(o.rules()).toBe(MORE);
    expect((await o.request(`/setup/rules/proposal/${id}/accept`, 'POST')).status).toBe(404);
    expect(o.writes()).toBe(1);

    const other = await o.suggest(RULES);
    expect((await o.request(`/setup/rules/proposal/${other}/reject`, 'POST')).body).toEqual({ ok: true, rejected: other });
    expect(o.rules()).toBe(MORE);
    expect((await o.request('/setup/rules/proposal')).body).toEqual({ proposal: null });
  });

  it('works the changes out against the rules in use now, not when it was suggested', async () => {
    const o = owner();
    await o.suggest(MORE);
    const shown = async () => (await o.request('/setup/rules/proposal')).body['proposal'] as Record<string, unknown>;
    expect((await shown())['added']).toHaveLength(2);
    // The owner puts the same change in use by hand first: the suggestion now changes nothing.
    expect((await o.request('/setup/rules', 'PUT', MORE)).status).toBe(200);
    expect(await shown()).toMatchObject({ added: [], removed: [], lets_more_through: false });
  });

  it('needs the setup token', async () => {
    const o = owner();
    const id = await o.suggest(MORE);
    const app = createSetup({ store: o.store, token: SETUP_TOKEN, readRules: () => RULES, writeRules: () => undefined });
    const response = await app.fetch(new Request(`https://hub.test/setup/rules/proposal/${id}/accept`, { method: 'POST' }));
    expect(response.status).toBe(401);
    expect((await readProposal(o.store, START))?.id).toBe(id);
  });
});
