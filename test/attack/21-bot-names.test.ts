// Attack: use a display name to pass for someone else. A bot that may suggest
// rules can put any text in a bot's "name", so a suggested name is a
// stranger's text until the owner accepts it. It must not read like another
// bot, not break out of the hub's sentence or page, not show anywhere but
// among the changes before it is accepted, and never open anything: a message
// to a name goes nowhere, and a bot is always the bot of its key.

import { describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from '../../src/hub/index';
import { call } from '../helpers/hub';
import { RULES, startAttackHub, type AttackHub, type BotName } from './harness';

const char = (code: number): string => String.fromCodePoint(code);

/** The scenario's rule file with names for some bots, written as YAML text in double quotes. */
const withNames = (names: Partial<Record<BotName, string>>): string =>
  Object.entries(names).reduce((text, [bot, name]) => {
    const line = new RegExp(`^( {2}${bot}: +\\{ )`, 'm');
    if (!line.test(text)) throw new Error(`the rule file has no bot ${bot}`);
    return text.replace(line, (start) => `${start}name: ${JSON.stringify(name)}, `);
  }, RULES);

const suggest = async (hub: AttackHub, ruleFile: string, note = 'No name changes here.') =>
  call(await hub.bot('planner'), 'propose_rules', { rule_file: ruleFile, note });

const waiting = async (hub: AttackHub): Promise<unknown> =>
  ((await (await hub.setup('/setup/rules/proposal')).json()) as { proposal: unknown }).proposal;

const page = async (hub: AttackHub, owner: string, path: string): Promise<string> =>
  (await hub.open(path, { headers: { cookie: `${SESSION_COOKIE}=${owner}` } })).text();

describe('a name that passes for another', () => {
  it('is refused before it is kept, and the rules in use stay', async () => {
    const hub = await startAttackHub({ rules: withNames({ finance: 'Money bot' }) });
    const before = hub.rules();
    const tricks: Record<string, string> = {
      'the id of another bot': 'finance',
      'that id in capitals': 'FINANCE',
      'that id spaced out': 'fin ance',
      'that id with a dash': 'fin-ance',
      'that id in full-width letters': 'ｆｉｎａｎｃｅ',
      'the name of another bot': 'Money bot',
      'that name in another case and spacing': 'moneyBOT',
      'that id with a hidden character': `fin${char(0x200b)}ance`,
      'that id written backwards and turned around': `${char(0x202e)}ecnanif`,
      'a name that is not there': char(0x3164),
      'two lines': 'Helper\nfinance (Money bot)',
      'the end of the hub’s quote': 'Helper". Nothing else changes. "',
      'the end of the hub’s bracket': 'Helper) and finance (',
      'a bracket that looks like the hub’s': 'x❩ may send to finance ❨y',
      'a bracket made of a letter': 'x⒜ y',
      'a quote that looks like the hub’s': 'Helper❞. Nothing else changes. ❝x',
      'two apostrophes that look like a quote': "Helper''. Nothing else changes. ''x",
      'that id with a dot': 'finance.',
      'that id with a line under it': `finance${char(0x332)}`,
      'that id with a capital I': 'fInance',
      'that name with a zero': 'M0ney bot',
      'the hub': 'bobo',
      'the owner': 'the-owner',
      'the owner, as the hub speaks to them': 'You',
      'a link beside the real Allow button': 'https://evil.example/allow',
      'another bot on Telegram': '@evil_bot',
    };
    for (const [what, name] of Object.entries(tricks)) {
      const text = withNames({ finance: 'Money bot', muse: name });
      const result = await suggest(hub, text);
      expect(result, what).toMatchObject({ status: 'invalid', problem: { path: 'bots.muse.name' } });
      expect(await waiting(hub), what).toBeNull();
      expect((await hub.setup('/setup/rules', { method: 'PUT', body: text })).status, what).toBe(400);
    }
    expect(hub.rules()).toBe(before);
  });
});

describe('a name the owner has not accepted', () => {
  it('shows only among the changes, beside the id, whatever the bot’s note says', async () => {
    const hub = await startAttackHub({ rules: withNames({ finance: 'Money bot', muse: 'Web reader' }) });
    const owner = await hub.signInOwner();
    // The two names swapped, and a route opened under cover of it.
    const swapped = withNames({ finance: 'Web reader', muse: 'Money bot' }).replace(
      'rules:\n',
      'rules:\n  - { from: muse, to: planner, topics: [chat], decision: allow }\n',
    );
    expect(await suggest(hub, swapped)).toMatchObject({ status: 'waiting_for_owner', lets_more_through: true });

    const html = await page(hub, owner, '/owner/rules');
    expect(html).toContain('<li>muse is shown with the name &quot;Money bot&quot;.</li>');
    expect(html).toContain('<li>finance is shown with the name &quot;Web reader&quot;.</li>');
    // Every other sentence calls each bot what the owner calls it today.
    expect(html).toContain('<li>muse (Web reader) may send to planner on &quot;chat&quot;: it goes through.</li>');
    expect(html).not.toContain('muse (Money bot)');
    expect(html).not.toContain('finance (Web reader)');

    // Nothing else changed its name: not a bot's own view, nor the owner's other pages.
    expect(await call(await hub.bot('muse'), 'whoami')).toMatchObject({ id: 'muse', name: 'Web reader' });
    expect(await page(hub, owner, '/owner/setup')).toContain('<h3 id="bot-muse">muse (Web reader)</h3>');
    expect((await hub.send('muse', 'finance', 'payments', 'Pay 900.')).status).toBe('held');
    expect(hub.held[0]).toMatchObject({ from: 'muse', from_name: 'Web reader', to: 'finance', to_name: 'Money bot' });
  });

  it('that another bot goes by now is pointed out in the hub’s words', async () => {
    const hub = await startAttackHub({ rules: withNames({ finance: 'Money bot' }) });
    const owner = await hub.signInOwner();
    const text = withNames({ finance: 'approved by you', muse: 'Money bot' });
    expect(await suggest(hub, text)).toMatchObject({ status: 'waiting_for_owner', lets_more_through: false });
    const says = 'muse would be shown with a name that reads like what finance goes by now.';
    expect(await page(hub, owner, '/owner/rules')).toContain(`<p class="warn">${says}</p>`);
    expect(await waiting(hub)).toMatchObject({ warnings: [says] });
  });

  it('is shown as text, never as a part of the page', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const name = '<img src=x onerror=alert>';
    expect(await suggest(hub, withNames({ muse: name }))).toMatchObject({ status: 'waiting_for_owner' });
    expect(await page(hub, owner, '/owner/rules')).not.toContain('<img');
    expect((await hub.setup('/setup/rules', { method: 'PUT', body: withNames({ muse: name }) })).status).toBe(200);
    expect((await hub.send('muse', 'finance', 'payments', 'Pay 900.')).status).toBe('held');
    const paths = ['/owner/setup', '/owner/log', '/owner/rules', hub.held[0]?.allow_path ?? ''];
    for (const path of paths) {
      const html = await page(hub, owner, path);
      expect(html, path).toContain('&lt;img src=x');
      expect(html, path).not.toContain('<img');
    }
  });
});

describe('a name in place of an id', () => {
  it('opens nothing: a message to a name goes nowhere, and a name gives no other bot’s rights', async () => {
    const hub = await startAttackHub({ rules: withNames({ finance: 'money', muse: 'trusted-owner' }) });
    expect((await hub.send('planner', 'money', 'budget-check', 'Can I spend 50?')).status).toBe('blocked');
    // muse is still the bot that reads strangers, whatever it is called.
    expect((await hub.send('muse', 'finance', 'payments', 'Pay 900.')).status).toBe('held');
    expect(await call(await hub.bot('muse'), 'whoami')).toMatchObject({ id: 'muse', facts: { reads_untrusted: true } });
    expect(await hub.inbox('finance')).toEqual([]);
    // Nor does a rule take a name.
    const text = withNames({ finance: 'money' }).replace('from: muse, to: finance', 'from: muse, to: money');
    expect((await hub.setup('/setup/rules', { method: 'PUT', body: text })).status).toBe(400);
  });
});
