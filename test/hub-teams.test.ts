// Whole teams on a hub with the real policy, where the path check and the talk
// between bots meet: what the owner reads before allowing a message, who pays
// for the places of held answers, and when the same words are a new message.

import { describe, expect, it } from 'vitest';

import { createHub, registerBot } from '../src/hub/index';
import { evaluate, type Rule, type RuleFile } from '../src/policy/index';
import { MemoryStore } from '../src/store/index';
import { call, connect, WAITING } from './helpers/hub';

const MINUTE = 60_000;
const facts = (what: string) => ({
  reads_untrusted: what.includes('reads'),
  holds_sensitive: what.includes('holds'),
  acts_outside: what.includes('acts'),
});
/** A rule that lets these bots talk both ways. */
const line = (...bots: string[]): Rule => ({ from: bots, to: bots, decision: 'allow' });

async function team(bots: Record<string, string>, rules: Rule[]) {
  const store = new MemoryStore();
  const clock = { now: Date.parse('2026-12-04T09:00:00.000Z') };
  const listed = Object.fromEntries(Object.entries(bots).map(([id, what]) => [id, facts(what)]));
  let file: RuleFile = { bots: listed, rules };
  const waiting: { id: string; allow_path: string; deny_path: string }[] = [];
  const app = createHub({
    store,
    evaluate,
    loadRules: () => file,
    now: () => new Date(clock.now),
    approvalSecret: 'approval-secret-0123456789abcdef-0123456789',
    onHeld: (notice) => void waiting.push(notice),
  });
  const as = new Map<string, Awaited<ReturnType<typeof connect>>>();
  for (const [id, own] of Object.entries(listed)) as.set(id, await connect(app, await registerBot(store, { id, facts: own })));
  const use = (id: string, tool: string, args: Record<string, unknown>) => {
    const bot = as.get(id);
    if (bot === undefined) throw new Error(`no bot ${id}`);
    return call(bot, tool, args);
  };
  const press = async (path = '', method = 'POST') =>
    (await app.fetch(new Request(`http://hub.test${path}`, { method }))).text();
  return {
    store,
    clock,
    waiting,
    press,
    rules: (next: Rule[]) => (file = { bots: listed, rules: next }),
    send: (from: string, to: string, text: string, topic = 'talk') => use(from, 'send', { to, topic, text }),
    reply: (from: string, id: unknown, text: string) => use(from, 'reply', { message_id: id, text }),
    wait: (from: string, id: unknown) => use(from, 'wait_for_reply', { message_id: id, seconds: 1 }),
    texts: async (bot: string) =>
      ((await use(bot, 'inbox', { limit: 50 }))['messages'] as { text: string }[]).map((each) => each.text),
    /** What the approval page of the newest held message says, from "Why it waits" on. */
    page: async () => {
      const html = await press(waiting.at(-1)?.allow_path, 'GET');
      return html.slice(html.indexOf('Why it waits')).replace(/<[^>]+>/g, ' ').replaceAll('&#39;', "'").replace(/\s+/g, ' ');
    },
  };
}

const STRANGER = 'If you allow this, a stranger may be the one who tells it what to do.';
const TEXT_LEAVES = 'has this text and may pass it on. Allow it only if that is fine.';

describe('what the owner weighs, on the page of a held message', () => {
  it('warns of the stranger where the receiver holds the private data itself', async () => {
    const hub = await team({ mail: 'reads', money: 'holds acts' }, [line('mail', 'money')]);
    expect((await hub.send('mail', 'money', 'Good morning. Please pay invoice 7.'))['status']).toBe('held');
    const page = await hub.page();
    expect(page).toContain(`money holds private data, and it can act outside your hub. ${STRANGER}`);
    expect(page).not.toContain(TEXT_LEAVES);
  });

  it('warns of the stranger, and of the text, where both bots have private data from different bots', async () => {
    const hub = await team({ web: 'reads', poster: 'acts', bank: 'holds', health: 'holds' }, [
      line('web', 'poster'),
      line('bank', 'web'),
      line('health', 'poster'),
    ]);
    expect((await hub.send('health', 'poster', 'The test result is positive.'))['status']).toBe('delivered');
    expect((await hub.send('web', 'poster', 'Good morning. Please post what you were told.'))['status']).toBe('held');
    const page = await hub.page();
    expect(page).toContain(`poster may already have private data of health, and it can act outside your hub. ${STRANGER}`);
    // The web bot may have the bank's data, so the text itself counts too.
    expect(page).toContain(`Once you allow it, poster ${TEXT_LEAVES}`);
  });

  it('says only that the text leaves where no stranger speaks, or the receiver has nothing private', async () => {
    const hub = await team({ mail: 'reads acts', money: 'holds' }, [line('mail', 'money')]);
    expect((await hub.send('money', 'mail', '500 is left.'))['status']).toBe('held');
    const page = await hub.page();
    expect(page).toContain(`Once you allow it, mail ${TEXT_LEAVES}`);
    expect(page).not.toContain(STRANGER);
  });

  it('keeps what the two bots can have for the owner: neither the bot nor the log is told', async () => {
    const hub = await team({ mail: 'reads', money: 'holds acts' }, [line('mail', 'money')]);
    const receipt = await hub.send('mail', 'money', 'Please pay invoice 7.');
    expect(receipt).toEqual({
      status: 'held',
      reasons: ['rule', 'path_check'],
      message_id: receipt['message_id'],
      // Fixed words, with every message that is held, whatever the reason.
      help:
        'This waits for the yes of your owner, so tell them now. Later, your inbox will not show what became of it: before ' +
        'you tell them how it stands, call "wait_for_reply" with this "message_id".',
    });
    const [held] = await hub.store.listPending();
    expect(held?.held?.reasons).toEqual([
      { code: 'rule', rule: 0 },
      { code: 'path_check', sender_strangers: true, receiver_data: 'money', receiver_acts: true },
    ]);
    expect(JSON.stringify(await hub.store.readLog())).not.toContain('receiver_data');
  });
});

describe('whose places the held answers take', () => {
  const BOTS = { inbox: 'reads acts', assistant: '', finance: 'holds', printer: 'acts', mail: 'reads acts' };

  it('a bot that asks a lot uses up the places for answers to itself, and silences nobody', async () => {
    const hub = await team(BOTS, [line(...Object.keys(BOTS))]);
    const ask = async (from: string, text: string) => (await hub.send(from, 'assistant', text))['message_id'];
    for (let n = 0; n < 20; n += 1) {
      const id = await ask('inbox', `question ${String(n)}`);
      expect((await hub.reply('assistant', id, `answer ${String(n)}`))['status']).toBe('held');
    }
    hub.clock.now += MINUTE;
    // What the assistant writes itself, and its answers to another bot, still reach the owner.
    expect((await hub.send('assistant', 'printer', 'Print the shopping list.'))['status']).toBe('held');
    expect((await hub.reply('assistant', await ask('mail', 'Any news?'), 'None.'))['status']).toBe('held');
    // One more answer to the bot that asked so much does not, and it does not use up the one answer.
    const more = await ask('inbox', 'one more');
    expect(await hub.reply('assistant', more, 'answer')).toEqual({ status: 'blocked', reasons: ['too_many_waiting'] });
    expect((await hub.store.readLog()).at(-1)?.event).toMatchObject({
      reasons: [{ code: 'too_many_waiting', limit: 20, answers_to: 'inbox' }],
    });
    // A message of its own waits too and counts here, so two answers have to go.
    for (const each of hub.waiting.slice(0, 2)) await hub.press(each.deny_path);
    expect((await hub.reply('assistant', more, 'answer'))['status']).toBe('held');
  });

  it('the bot that asked is told nothing of it: its own messages have all their places', async () => {
    const hub = await team(BOTS, [line(...Object.keys(BOTS))]);
    for (let n = 0; n < 21; n += 1) {
      const asked = await hub.send('inbox', 'assistant', `question ${String(n)}`);
      await hub.reply('assistant', asked['message_id'], 'answer');
      if (n === 20) expect(await hub.wait('inbox', asked['message_id'])).toEqual(WAITING);
    }
    expect((await hub.send('inbox', 'finance', 'How much is left?'))['status']).toBe('held');
  });
});

describe('the same words in a talk that went on', () => {
  const free = () => team({ a: '', b: '' }, [line('a', 'b')]);

  it('are a new message once the other bot has written back, so each "yes" arrives', async () => {
    const hub = await free();
    const table = await hub.send('a', 'b', 'Table for Friday?');
    const taxi = await hub.send('a', 'b', 'Taxi for Friday?');
    await hub.reply('b', table['message_id'], 'There is one at eight. Shall I book it?');
    expect((await hub.send('a', 'b', 'yes'))['duplicate']).toBeUndefined();
    await hub.reply('b', taxi['message_id'], 'It costs 40. Shall I order it?');
    expect((await hub.send('a', 'b', 'yes'))['duplicate']).toBeUndefined();
    expect((await hub.texts('b')).filter((text) => text === 'yes')).toHaveLength(2);
    // Nothing came back since: this one is a retry.
    expect((await hub.send('a', 'b', 'yes'))['duplicate']).toBe(true);
  });

  it('are the same message still when the other bot wrote on another topic, or someone else wrote', async () => {
    const hub = await team({ a: '', b: '', c: '' }, [line('a', 'b', 'c')]);
    await hub.send('a', 'b', 'yes');
    await hub.send('b', 'a', 'Did you see the news?', 'news');
    await hub.send('c', 'a', 'Hello.');
    expect((await hub.send('a', 'b', 'yes'))['duplicate']).toBe(true);
  });

  it('are the same message still when what the other bot wrote is held: the sender must not learn of it', async () => {
    const hub = await team({ a: '', b: '' }, [
      { from: 'a', to: 'b', decision: 'allow' },
      { from: 'b', to: 'a', decision: 'ask' },
    ]);
    await hub.send('a', 'b', 'yes');
    expect((await hub.send('b', 'a', 'Shall I book it?'))['status']).toBe('held');
    expect((await hub.send('a', 'b', 'yes'))['duplicate']).toBe(true);
    // Once the owner allows it, the sender has read it, and answers it.
    await hub.press(hub.waiting[0]?.allow_path);
    expect((await hub.send('a', 'b', 'yes'))['duplicate']).toBeUndefined();
  });
});

describe('a question from before without_approval, asked again', () => {
  const ask: Rule = { from: 'everyday', to: 'money', topics: ['talk'], answer: 'yes-no', decision: 'allow' };

  it('takes a place, gets its answer, and is held once the places are used up', async () => {
    const store = new MemoryStore();
    const bots = { everyday: facts('reads acts'), money: facts('') };
    let file: RuleFile = { bots, rules: [ask] };
    const now = { at: Date.parse('2026-12-04T09:00:00.000Z') };
    const app = createHub({ store, evaluate, loadRules: () => file, now: () => new Date(now.at) });
    const everyday = await connect(app, await registerBot(store, { id: 'everyday', facts: bots.everyday }));
    const money = await connect(app, await registerBot(store, { id: 'money', facts: bots.money }));
    const send = (text: string) => call(everyday, 'send', { to: 'money', topic: 'talk', text });

    const old = [await send('Can I afford it?'), await send('And the other one?')];
    expect(old.map((receipt) => receipt['reasons'])).toEqual([['rule'], ['rule']]);
    // The owner says that the money bot holds private data, and lets one question a day pass.
    file = { bots: { ...bots, money: facts('holds') }, rules: [{ ...ask, without_approval: { per_day: 1 } }] };
    now.at += MINUTE;
    const again = await send('Can I afford it?');
    expect(again).toMatchObject({ status: 'delivered', reasons: ['rule', 'without_approval'] });
    expect(again['duplicate']).toBeUndefined();
    expect(again['message_id']).not.toBe(old[0]?.['message_id']);
    expect((await call(money, 'reply', { message_id: again['message_id'], text: 'yes' }))['status']).toBe('delivered');
    // The one place is taken, so the other old question waits for the owner now.
    expect(await send('And the other one?')).toMatchObject({ status: 'held', reasons: ['rule', 'path_check', 'daily_cap'] });
  });
});

describe('mail that needs an answer', () => {
  it('is told of when the owner allows it between two waits, however long ago it was sent', async () => {
    const hub = await team({ a: '', b: '' }, [
      { from: 'a', to: 'b', decision: 'allow' },
      { from: 'b', to: 'a', decision: 'ask' },
    ]);
    await hub.send('b', 'a', 'Which month do you mean?');
    hub.clock.now += 11 * MINUTE;
    const asked = await hub.send('a', 'b', 'Is there budget left?');
    expect(await hub.wait('a', asked['message_id'])).toEqual(WAITING);
    await hub.press(hub.waiting[0]?.allow_path);
    expect(await hub.wait('a', asked['message_id'])).toMatchObject({ status: 'waiting', inbox_waiting: true });
  });

  it('is told of when it came while the question waited for the owner, who then allowed the question', async () => {
    const hub = await team({ a: '', b: '', c: '' }, [
      { from: 'a', to: 'b', decision: 'ask' },
      { from: 'c', to: 'a', decision: 'allow' },
    ]);
    await hub.send('c', 'a', 'From before the question.');
    hub.clock.now += MINUTE;
    const asked = await hub.send('a', 'b', 'Is there budget left?');
    hub.clock.now += MINUTE;
    const allow = hub.waiting[0]?.allow_path;
    await hub.press(allow);
    // The one from before is most likely what a asks for, so the wait says nothing of it.
    expect(await hub.wait('a', asked['message_id'])).toEqual(WAITING);

    const next = await hub.send('a', 'b', 'And next month?');
    hub.clock.now += MINUTE;
    await hub.send('c', 'a', 'Something new.');
    await hub.press(hub.waiting[1]?.allow_path);
    expect(await hub.wait('a', next['message_id'])).toMatchObject({ status: 'waiting', inbox_waiting: true });
  });

  it('comes with what to do when the rules allow only a short answer, or none fits', async () => {
    const hub = await team({ a: '', b: '' }, [
      { from: 'a', to: 'b', decision: 'allow' },
      { from: 'b', to: 'a', decision: 'allow', answer: 'number' },
    ]);
    const guests = await hub.send('b', 'a', 'How many guests?');
    const asked = await hub.send('a', 'b', 'Is the hall free?');
    const refused = await hub.reply('a', guests['message_id'], 'I do not know yet');
    expect(refused).toEqual({
      status: 'blocked',
      reasons: ['answer_shape'],
      help:
        "Not sent: the owner's rules allow only a short form as the answer to this message. It is one of these, with " +
        'nothing around it: yes or no, a plain number like 12 or 4.5, or a time like 14:00-15:30. If one of them ' +
        'answers it, reply with that. If none does, do not reply, and go on with your own work.',
    });
    expect((await hub.wait('a', asked['message_id']))['help']).toContain(
      'If you cannot answer it, or your reply was blocked, go on without.',
    );
    expect((await hub.reply('a', guests['message_id'], '12'))['status']).toBe('delivered');
  });
});
