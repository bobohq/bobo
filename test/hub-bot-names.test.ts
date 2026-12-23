// Bots' display names in the hub: what a bot sees of them, where the owner
// sees them, and the form that changes one. What must hold: the id stands
// beside every name; a name never stands for an id; changing a name changes
// that name in the owner's file and nothing else, comments and layout
// included; and a suggested name is seen before it is accepted.

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, registerBot, SESSION_COOKIE, type HeldNotice } from '../src/hub/index';
import { renameBot, typedName } from '../src/hub/bot-names';
import { connectPage } from '../src/hub/connect-page';
import type { ProposalNotice } from '../src/hub/proposals';
import { keepNames, keptNames, putRulesInUse } from '../src/hub/registration';
import { parseRuleFile } from '../src/hub/rules';
import { noticeText, proposalNoticeText } from '../src/hub/telegram';
import { MemoryStore } from '../src/store/index';
import { call, connect } from './helpers/hub';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'http://hub.test';
const START = Date.parse('2026-12-23T10:00:00.000Z');

const RULES = `# My bots.
bots:
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }  # the phone
  finance:  { reads_untrusted: false, holds_sensitive: true,  acts_outside: true }  # careful

rules:
  - { from: calendar, to: finance, topics: [budget-check], decision: allow }
  - { from: calendar, to: finance, topics: [payments], decision: ask } # ask me
`;
const NAMED = RULES.replace('finance:  { ', 'finance:  { name: "בוט הכסף", ').replace(
  'calendar: { ',
  'calendar: { name: "Day <planner>", ',
);

const parsed = (text: string) => {
  const result = parseRuleFile(text);
  if (!result.ok) throw new Error(result.problem.message);
  return result.rules;
};

async function world(options: { text?: string; canWrite?: boolean } = {}) {
  const clock = { now: START };
  const now = () => new Date(clock.now);
  const store = new MemoryStore();
  const state = { text: options.text ?? RULES, writes: 0 };
  const held: HeldNotice[] = [];
  const proposed: ProposalNotice[] = [];
  const rings: Record<string, unknown>[] = [];
  const keys = {
    calendar: await registerBot(store, {
      id: 'calendar',
      facts: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
    }),
    finance: await registerBot(store, {
      id: 'finance',
      facts: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
    }),
  };
  const writeRules = (text: string) => {
    state.text = text;
    state.writes += 1;
  };
  await keepNames(store, parsed(state.text));
  const app = createHub({
    store,
    now,
    loadRules: () => parsed(state.text),
    readRulesText: () => state.text,
    ...(options.canWrite === false ? {} : { writeRules }),
    approvalSecret: 'approval-secret-0123456789abcdef-0123456789',
    onHeld: (notice) => void held.push(notice),
    onProposal: (notice) => void proposed.push(notice),
    doorbells: new Map([['finance', { url: 'https://bell.example/ring', key: 'k' }]]),
    doorbellFetch: (_url, init) => {
      rings.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return Promise.resolve(new Response(null));
    },
  });
  const fetch = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, init));

  const passkey = await softPasskey('hub.test');
  const link = await newEnrollLink(store, now());
  const json = (path: string, body: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const asked = (await (await json(`${link.path}/options`, {})).json()) as {
    options: { challenge: string; rp: { id?: string } };
  };
  const done = await json(link.path, { credential: await passkey.register(asked.options, ORIGIN) });
  const cookie = `${SESSION_COOKIE}=${/__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1] ?? ''}`;

  const page = async (path: string) => (await fetch(path, { headers: { cookie } })).text();
  const post = (path: string, fields: Record<string, string>) =>
    fetch(path, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
  const fingerprint = async (): Promise<string> =>
    /name="rules" value="([0-9a-f]{64})"/.exec(await page('/owner/setup'))?.[1] ?? '';
  /** Sends the Change name form, as the page does. */
  const rename = async (bot: string, name: string, rules?: string) => {
    const response = await post('/owner/setup/name', { bot, name, rules: rules ?? (await fingerprint()) });
    return { status: response.status, html: await response.text() };
  };
  const bot = (id: keyof typeof keys) => connect(app, keys[id]);
  return { app, store, state, clock, keys, held, proposed, rings, fetch, page, post, fingerprint, rename, bot };
}

const HEBREW = 'finance (בוט הכסף)';
const PLANNER = 'calendar (Day &lt;planner&gt;)';

describe('what a bot sees of names', () => {
  it('whoami and list_peers give the name beside the id', async () => {
    const { bot } = await world({ text: NAMED });
    expect(await call(await bot('finance'), 'whoami')).toMatchObject({ id: 'finance', name: 'בוט הכסף' });
    expect(await call(await bot('calendar'), 'list_peers')).toEqual({
      peers: [{ bot: 'finance', name: 'בוט הכסף', topics: ['budget-check', 'payments'], any_topic: false }],
    });
  });

  it('gives no name field where there is no name', async () => {
    const { bot } = await world();
    expect(await call(await bot('finance'), 'whoami')).not.toHaveProperty('name');
    expect(await call(await bot('calendar'), 'list_peers')).toEqual({
      peers: [{ bot: 'finance', topics: ['budget-check', 'payments'], any_topic: false }],
    });
  });

  it('whoami still answers when the rules cannot be loaded', async () => {
    const { bot, state } = await world({ text: NAMED });
    state.text = 'bots: {';
    const who = await call(await bot('finance'), 'whoami');
    expect(who).toMatchObject({ id: 'finance' });
    expect(who).not.toHaveProperty('name');
  });

  it('send takes the id only, and what arrives says the id', async () => {
    const { bot } = await world({ text: NAMED.replace('בוט הכסף', 'money') });
    const calendar = await bot('calendar');
    expect(await call(calendar, 'send', { to: 'money', topic: 'budget-check', text: 'ok?' })).toMatchObject({
      status: 'blocked',
    });
    expect(await call(calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'ok?' })).toMatchObject({
      status: 'delivered',
    });
    const inbox = await call(await bot('finance'), 'inbox');
    expect(inbox['messages']).toMatchObject([{ from: 'calendar' }]);
    expect(JSON.stringify(inbox)).not.toContain('planner');
  });
});

describe('where the owner sees names', () => {
  it('on the approval page and its answer, from what was kept when the file went in use', async () => {
    const { bot, held, fetch } = await world({ text: NAMED });
    await call(await bot('calendar'), 'send', { to: 'finance', topic: 'payments', text: 'Pay 5' });
    const notice = held[0];
    if (notice === undefined) throw new Error('nothing was held');
    expect(notice).toMatchObject({
      from: 'calendar',
      from_name: 'Day <planner>',
      to: 'finance',
      to_name: 'בוט הכסף',
    });
    const text = noticeText(notice, START);
    expect(text).toContain('From: calendar (Day <planner>)\nTo: finance (בוט הכסף)\n');

    const asked = await (await fetch(notice.allow_path)).text();
    expect(asked).toContain(`<dt>From</dt><dd>${PLANNER}</dd>`);
    expect(asked).toContain(`<dt>To</dt><dd>${HEBREW}</dd>`);
    const answered = await (await fetch(notice.allow_path, { method: 'POST' })).text();
    expect(answered).toContain(`from ${PLANNER} is now in the inbox of ${HEBREW}`);
  });

  it('in the log as the name of now, while the entry keeps only the id', async () => {
    const { bot, page, store, rename } = await world({ text: NAMED });
    await call(await bot('calendar'), 'send', { to: 'finance', topic: 'budget-check', text: 'ok?' });
    const before = JSON.stringify(await store.readLog());
    expect(before).not.toContain('planner');
    expect(before).not.toContain('הכסף');
    expect(await page('/owner/log')).toContain(
      'A message from calendar (now Day &lt;planner&gt;) to finance (now בוט הכסף) on',
    );
    await rename('finance', 'Purse');
    const later = await page('/owner/log');
    expect(later).toContain('to finance (now Purse) on');
    expect(later).toContain('The log keeps a bot’s id. The name after it, marked now, is from your rule file today.');
    expect(later).toContain('Every entry up to here fits the chain');
    // The entry about the message is as it was written.
    expect(JSON.stringify(await store.readLog())).toBe(before);
  });

  it('says nothing about names in the log where no bot has one', async () => {
    const { bot, page } = await world();
    await call(await bot('calendar'), 'send', { to: 'finance', topic: 'budget-check', text: 'ok?' });
    const html = await page('/owner/log');
    expect(html).toContain('A message from calendar to finance on');
    expect(html).not.toContain('marked now');
  });

  it('in a ring, beside the bot’s id', async () => {
    const named = await world({ text: NAMED });
    await call(await named.bot('calendar'), 'send', { to: 'finance', topic: 'budget-check', text: 'ok?' });
    const plain = await world();
    await call(await plain.bot('calendar'), 'send', { to: 'finance', topic: 'budget-check', text: 'ok?' });
    await expect.poll(() => named.rings.length + plain.rings.length).toBe(2);
    expect(named.rings[0]).toMatchObject({ bot: 'finance', name: 'בוט הכסף' });
    expect(plain.rings[0]).not.toHaveProperty('name');
  });

  it('on the page where an app is connected', () => {
    const facts = { clientName: 'App', redirectHost: 'a.example', redirectUri: 'https://a.example/', redirectIsLoopback: false };
    const html = connectPage(
      facts,
      { action: '/authorize', handle: 'h' },
      [
        { id: 'finance', name: 'A <b>', hasKey: false, apps: 0 },
        { id: 'calendar', hasKey: false, apps: 0 },
      ],
      100,
    );
    expect(html).toContain('value="finance" required> <strong>finance (A &lt;b&gt;)</strong></label>');
    expect(html).toContain('value="calendar" required> <strong>calendar</strong></label>');
  });

  it('on the setup page, with each bot’s own field to change it', async () => {
    const { page } = await world({ text: NAMED });
    const html = await page('/owner/setup');
    expect(html).toContain(`<h3 id="bot-finance">${HEBREW}</h3>`);
    expect(html).toContain(`<h3 id="bot-calendar">${PLANNER}</h3>`);
    expect(html).toContain('<input type="text" id="name-calendar" name="name" value="Day &lt;planner&gt;"');
    expect(html.match(/<button type="submit" aria-label="Change name of (finance|calendar)">Change name<\/button>/g)).toHaveLength(2);
  });
});

describe('a suggested name', () => {
  const suggest = async (hub: Awaited<ReturnType<typeof world>>, text: string) =>
    call(await hub.bot('calendar'), 'propose_rules', { rule_file: text, note: 'Only tidying.' });

  it('is said in the hub’s words before it is accepted, and is used nowhere else until then', async () => {
    const hub = await world({ text: NAMED });
    // finance gets the name of calendar, and calendar another.
    const text = NAMED.replace('Day <planner>', 'Other').replace('בוט הכסף', 'Day <planner>');
    expect(await suggest(hub, text)).toMatchObject({
      status: 'waiting_for_owner',
      added: ['calendar is shown with the name "Other".', 'finance is shown with the name "Day <planner>".'],
      removed: ['calendar is shown with the name "Day <planner>".', 'finance is shown with the name "בוט הכסף".'],
      lets_more_through: false,
    });
    const html = await hub.page('/owner/rules');
    expect(html).toContain(`<h1>${PLANNER} suggests new rules</h1>`);
    expect(html).toContain('<li>finance is shown with the name &quot;Day &lt;planner&gt;&quot;.</li>');
    expect(html).toContain(`<option value="finance">${HEBREW}</option>`);
    expect(html).not.toContain('Nothing would change');
    expect(hub.proposed).toMatchObject([{ from: 'calendar', from_name: 'Day <planner>' }]);
    expect(proposalNoticeText(hub.proposed[0] as ProposalNotice, START)).toMatch(/^calendar \(Day <planner>\) suggests/);
    expect(await call(await hub.bot('finance'), 'whoami')).toMatchObject({ name: 'בוט הכסף' });

    const id = /name="id" value="([^"]+)"/.exec(html)?.[1] ?? '';
    const rules = /name="rules" value="([^"]+)"/.exec(html)?.[1] ?? '';
    expect((await hub.post('/owner/rules/answer', { id, decision: 'accept', rules })).status).toBe(200);
    expect(await call(await hub.bot('finance'), 'whoami')).toMatchObject({ id: 'finance', name: 'Day <planner>' });
    expect((await keptNames(hub.store, START)).get('finance')).toBe('Day <planner>');
  });

  it('is refused, with the reason, when it would pass for another bot or hide something', async () => {
    const hub = await world();
    for (const [name, why] of [
      ['Calendar', 'reads like the name or the id of another bot'],
      ['Mo\\u202Eney', 'cannot be seen'],
      ['Money) may do all', 'round brackets'],
    ] as const) {
      const result = await suggest(hub, RULES.replace('finance:  { ', `finance:  { name: "${name}", `));
      expect(result, name).toMatchObject({ status: 'invalid', problem: { path: 'bots.finance.name', line: 4 } });
      expect((result['problem'] as { message: string }).message).toContain(why);
    }
    expect(await hub.page('/owner/rules')).toContain('No suggestion waits');
  });
});

describe('the problem with a name in the file', () => {
  it('is told with its place, and with YAML’s surprises', () => {
    const problem = (value: string) => {
      const result = parseRuleFile(RULES.replace('finance:  { ', `finance:  { name: ${value}, `));
      return result.ok ? undefined : result.problem;
    };
    expect(problem('" "')?.message).toBe(
      'Line 4, column 15: "bots.finance.name" is not a name a bot can have. A name needs a letter, a number or an emoji: it cannot be empty or only spaces and punctuation. A bot without a name has no "name" field.',
    );
    expect(problem('123')?.message).toContain('It is written 123, read as a number. In quotes it would be text.');
    expect(problem('&n Money')?.kind).toBe('unsupported');
    expect(problem('!!str Money')?.kind).toBe('unsupported');
    expect(problem('Money bot')).toBeUndefined();
    expect(problem('no')).toBeUndefined();
  });
});

describe('changing a name in the text of a rule file', () => {
  const FACTS = 'reads_untrusted: false, holds_sensitive: true, acts_outside: false';
  const block = (inside: string) => `bots:\n  # the money\n  finance:\n${inside}\n  # the days\n  cal: { ${FACTS} }\nrules: []\n`;
  const LINES = '    # its facts\n    reads_untrusted: false\n    holds_sensitive: true\n    acts_outside: false   # never';
  const flow = (inside: string) => `bots:\n  finance: ${inside} # kept\nrules: []\n`;
  const renamed = (text: string, name: string | undefined, id = 'finance'): string => {
    const result = renameBot(text, id, name);
    if (!result.ok) throw new Error(result.reason === 'refused' ? result.message : result.reason);
    return result.text;
  };

  it.each<[string, string, string | undefined, string]>([
    ['adds to braces', flow(`{ ${FACTS} }`), 'Money', flow(`{ ${FACTS}, name: "Money" }`)],
    ['adds to braces with a last comma', flow(`{ ${FACTS}, }`), 'Money', flow(`{ ${FACTS}, name: "Money", }`)],
    ['changes in braces', flow(`{ name: Old one, ${FACTS} }`), 'כסף', flow(`{ name: "כסף", ${FACTS} }`)],
    ['removes the first', flow(`{ name: 'Old', ${FACTS} }`), undefined, flow(`{ ${FACTS} }`)],
    ['removes the last', flow(`{ ${FACTS}, name: "Old" }`), undefined, flow(`{ ${FACTS} }`)],
    ['adds to a block', block(LINES), 'Money', block(`${LINES}\n    name: "Money"`)],
    ['changes in a block', block(`    name: Old # mine\n${LINES}`), 'Money', block(`    name: "Money" # mine\n${LINES}`)],
    ['removes from a block', block(`    name: Old\n${LINES}`), undefined, block(LINES)],
    [
      'removes from a block and leaves the comment beside it',
      block(`    name: Old  # mine\n${LINES}`),
      undefined,
      block(`    # mine\n${LINES}`),
    ],
    [
      'removes a line of its own in braces, not the comma in a comment above',
      flow(`{\n    ${FACTS}, # a,\n    name: Old\n  }`),
      undefined,
      flow(`{\n    ${FACTS}, # a,\n  }`),
    ],
    ['writes a quote inside a word safely', flow(`{ ${FACTS} }`), 'רו"ח', flow(`{ ${FACTS}, name: "רו\\"ח" }`)],
  ])('%s, and touches nothing else', (_what, before, name, after) => {
    expect(renamed(before, name)).toBe(after);
    expect(parsed(after).bots['finance']?.name).toBe(name);
  });

  it('keeps Windows line ends, a file with no last line end, and JSON', () => {
    const windows = block(LINES).replaceAll('\n', '\r\n');
    expect(renamed(windows, 'Money')).toBe(block(`${LINES}\n    name: "Money"`).replaceAll('\n', '\r\n'));
    expect(renamed(renamed(windows, 'Money'), undefined)).toBe(windows);
    const cut = `rules: []\nbots:\n  finance:\n${LINES}`;
    expect(renamed(cut, 'Money')).toBe(`${cut}\n    name: "Money"`);
    const json = JSON.stringify(parsed(RULES), null, 2);
    const named = renamed(json, 'Money');
    expect((JSON.parse(named) as { bots: Record<string, unknown> }).bots['finance']).toMatchObject({ name: 'Money' });
    expect(JSON.parse(renamed(named, undefined))).toEqual(JSON.parse(json));
  });

  it('gives the file back as it was, byte for byte, after a name is added and removed', () => {
    for (const text of [RULES, flow(`{ ${FACTS} }`), block(LINES), JSON.stringify(parsed(RULES), null, 1)]) {
      for (const id of Object.keys(parsed(text).bots)) {
        const once = renamed(text, 'Some name', id);
        const twice = renamed(once, 'שם אחר', id);
        expect(parsed(twice).bots[id]?.name).toBe('שם אחר');
        expect(renamed(twice, undefined, id)).toBe(text);
      }
    }
  });

  it('is not fooled by the same words elsewhere in the file', () => {
    const text = `# finance: { name: "Old" }\n${flow(`{ name: Old, ${FACTS} }`)}# name: Old\n`;
    expect(renamed(text, 'New')).toBe(`# finance: { name: "Old" }\n${flow(`{ name: "New", ${FACTS} }`)}# name: Old\n`);
  });

  it('changes nothing where it cannot do so safely, and says to edit the file', () => {
    const literal = block(`    name: |-\n      Old\n${LINES}`);
    const explicit = `bots:\n  finance:\n    ? reads_untrusted\n    : false\n    ? holds_sensitive\n    : true\n    ? acts_outside\n    : false\nrules: []\n`;
    // A comment between the field and its value would go with the name.
    const between = block(`    name: # my note\n      Money bot\n${LINES}`);
    const inBraces = flow(`{\n    name: # my note\n      Money bot,\n    ${FACTS}\n  }`);
    for (const text of [between, inBraces]) {
      expect(parsed(text).bots['finance']?.name).toBe('Money bot');
      expect(renameBot(text, 'finance', undefined)).toMatchObject({ ok: false, reason: 'refused' });
      expect(renamed(text, 'New')).toBe(text.replace('Money bot', '"New"'));
    }
    for (const text of [literal, explicit, 'bots: {']) {
      expect(renameBot(text, 'finance', 'New')).toMatchObject({ ok: false, reason: 'refused', message: expect.stringContaining('Change it in the file') as string });
    }
    for (const id of ['nobody', 'constructor', '__proto__']) {
      expect(renameBot(RULES, id, 'New')).toMatchObject({ ok: false, reason: 'refused' });
    }
  });

  it('refuses a name that would make the file larger than is read', () => {
    const room = 64 * 1024 - RULES.length - 3;
    const full = `${RULES}# ${'x'.repeat(room)}\n`;
    expect(parseRuleFile(full).ok).toBe(true);
    expect(renameBot(full, 'finance', 'Money')).toMatchObject({ message: expect.stringContaining('larger than 64 KiB') as string });
  });

  it('tidies the spaces of what was typed, and reads an empty field as no name', () => {
    expect(typedName('  Money   bot ')).toBe('Money bot');
    expect(typedName('')).toBeUndefined();
    expect(typedName('   ')).toBeUndefined();
  });
});

describe('the Change name form', () => {
  it('names a bot in Hebrew and then in English, and its key, inbox and rules still work', async () => {
    const hub = await world();
    await call(await hub.bot('calendar'), 'send', { to: 'finance', topic: 'budget-check', text: 'first' });

    const hebrew = await hub.rename('finance', ' בוט  הכסף ');
    expect(hebrew.status).toBe(200);
    expect(hebrew.html).toContain('<p>finance is now shown with the name &quot;בוט הכסף&quot;.');
    expect(hub.state.text).toBe(RULES.replace('acts_outside: true }  # careful', 'acts_outside: true, name: "בוט הכסף" }  # careful'));
    expect(await call(await hub.bot('finance'), 'whoami')).toMatchObject({ id: 'finance', name: 'בוט הכסף' });

    const english = await hub.rename('finance', 'Money bot');
    expect(english.html).toContain('<h3 id="bot-finance">finance (Money bot)</h3>');
    expect(await call(await hub.bot('calendar'), 'list_peers')).toMatchObject({ peers: [{ bot: 'finance', name: 'Money bot' }] });
    await call(await hub.bot('calendar'), 'send', { to: 'finance', topic: 'budget-check', text: 'second' });
    const inbox = (await call(await hub.bot('finance'), 'inbox'))['messages'] as { text: string }[];
    expect(inbox.map((message) => message.text)).toEqual(['first', 'second']);

    const none = await hub.rename('finance', '');
    expect(none.html).toContain('finance has no name now.');
    expect(hub.state.text).toBe(RULES);
    expect(hub.state.writes).toBe(3);
    expect((await keptNames(hub.store, START)).size).toBe(0);
  });

  it('writes nothing for the name the bot has, one it may not have, or a file that changed since', async () => {
    const hub = await world({ text: NAMED });
    const seen = await hub.fingerprint();
    expect(await hub.rename('finance', 'בוט הכסף')).toMatchObject({ status: 200 });
    const taken = await hub.rename('finance', 'CALENDAR');
    expect(taken.status).toBe(400);
    expect(taken.html).toContain('<p class="warn">The name of finance was not changed. This name reads like');
    expect((await hub.rename('finance', `Mo\u202eney`)).status).toBe(400);
    expect((await hub.rename('finance', 'x\ny')).status).toBe(400);
    expect((await hub.rename('nobody', 'Money')).status).toBe(400);
    expect(hub.state.writes).toBe(0);

    hub.state.text = `# later\n${NAMED}`;
    for (const rules of [seen, '', '0'.repeat(64)]) {
      const stale = await hub.rename('finance', 'Money', rules);
      expect(stale.status).toBe(409);
      expect(stale.html).toContain('Your rule file changed since you opened this page, so no name was changed.');
    }
    expect(hub.state.writes).toBe(0);
  });

  it('gives back what was typed when it is refused, so that it can be corrected', async () => {
    const hub = await world({ text: NAMED });
    for (const [rules, status] of [[undefined, 400], ['0'.repeat(64), 409]] as const) {
      const refused = await hub.rename('finance', 'Money "bot"', rules);
      expect(refused.status).toBe(status);
      expect(refused.html).toContain('name="name" value="Money &quot;bot&quot;"');
      // The bot is still called what the file calls it, and the other form is as it was.
      expect(refused.html).toContain(`<h3 id="bot-finance">${HEBREW}</h3>`);
      expect(refused.html).toContain('name="name" value="Day &lt;planner&gt;"');
    }
  });

  it('never undoes a change made at the same moment: one goes in use, and the other is told', async () => {
    const blocked = RULES.replace('topics: [budget-check], decision: allow', 'topics: [budget-check], decision: block');
    for (const order of ['rules first', 'name first']) {
      const hub = await world();
      const rules = await hub.fingerprint();
      const paste = () => hub.post('/owner/setup/rules', { text: blocked, rules });
      const rename = () => hub.post('/owner/setup/name', { bot: 'calendar', name: 'Days', rules });
      const answers = await Promise.all((order === 'rules first' ? [paste, rename] : [rename, paste]).map(async (send) => send()));
      expect(answers.map((answer) => answer.status).sort(), order).toEqual([200, 409]);
      expect(hub.state.writes, order).toBe(1);
      const pasted = answers[order === 'rules first' ? 0 : 1]?.status === 200;
      expect(hub.state.text === blocked, order).toBe(pasted);
    }
    for (const same of ['name', 'rules']) {
      const hub = await world();
      const rules = await hub.fingerprint();
      const send = (bot: string) =>
        same === 'name'
          ? hub.post('/owner/setup/name', { bot, name: `The ${bot} bot`, rules })
          : hub.post('/owner/setup/rules', { text: `# ${bot}\n${RULES}`, rules });
      const answers = await Promise.all(['finance', 'calendar'].map(async (bot) => send(bot)));
      expect(answers.map((answer) => answer.status).sort(), same).toEqual([200, 409]);
      expect(hub.state.writes, same).toBe(1);
    }
  });

  it('is not offered, and is refused, where the hub cannot write its rule file', async () => {
    const hub = await world({ text: NAMED, canWrite: false });
    const html = await hub.page('/owner/setup');
    expect(html).toContain(`<h3 id="bot-finance">${HEBREW}</h3>`);
    expect(html).not.toContain('Change name');
    expect((await hub.post('/owner/setup/name', { bot: 'finance', name: 'Money', rules: '' })).status).toBe(400);
    expect(hub.state.text).toBe(NAMED);
  });
});

describe('the names kept for the approval pages', () => {
  it('never stop a file from going in use: if they cannot be kept, the pages show ids', async () => {
    const facts = { reads_untrusted: false, holds_sensitive: false, acts_outside: false };
    class Failing extends MemoryStore {
      override kvPut(key: string, value: string, until?: number): Promise<void> {
        return key === 'bots:names' && value.includes('Purse') ? Promise.reject(new Error('full')) : super.kvPut(key, value, until);
      }
    }
    const store = new Failing();
    await registerBot(store, { id: 'finance', facts });
    const put = (text: string) => putRulesInUse(store, () => undefined, text, parsed(text), new Date(START));
    await put(NAMED);
    for (const bot of await store.listBots()) await store.putBot({ ...bot, facts });
    expect(await put(NAMED.replace('בוט הכסף', 'Purse'))).toMatchObject({ ok: true });
    expect((await store.listBots())[0]?.facts).toEqual({ reads_untrusted: false, holds_sensitive: true, acts_outside: true });
    expect((await keptNames(store, START)).size).toBe(0);
  });

  it('follow the file each time one is put in use, and an unreadable record gives none', async () => {
    const store = new MemoryStore();
    const put = (text: string) => putRulesInUse(store, () => undefined, text, parsed(text), new Date(START));
    await put(NAMED);
    expect([...(await keptNames(store, START))]).toEqual([
      ['calendar', 'Day <planner>'],
      ['finance', 'בוט הכסף'],
    ]);
    await put(RULES);
    expect((await keptNames(store, START)).size).toBe(0);
    await store.kvPut('bots:names', '{');
    expect((await keptNames(store, START)).size).toBe(0);
  });
});
