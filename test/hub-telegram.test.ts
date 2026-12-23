// Telling the owner on Telegram. The hub learns the owner's chat only from a
// one-time code the owner sends their own bot, keeps only the code's hash,
// and then sends a notice for each held message: names and two buttons,
// never the message text. Telegram failing changes nothing about a message.
//
// Telegram is a fake here: a fetch that answers the three Bot API methods
// the hub uses, as the Bot API documents them.

import { describe, expect, it } from 'vitest';

import { approvalLinks, DEFAULT_HOLD_MS, DEFAULT_LINK_MS } from '../src/hub/approvals';
import type { HeldNotice } from '../src/hub/index';
import { createSetup } from '../src/hub/setup';
import {
  CHAT_KEY,
  CODE_KEY,
  finishPairing,
  isTelegramToken,
  noticeText,
  PAIR_MS,
  PAIRED_TEXT,
  span,
  startPairing,
  TELEGRAM_API,
  telegramNotifier,
  type TelegramDeps,
} from '../src/hub/telegram';
import { MemoryStore, SqlStore, type Store } from '../src/store/index';
import { call, connect, startHub, tablePolicy } from './helpers/hub';
import { openSqlite } from './helpers/sqlite';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const SETUP_TOKEN = 'owner-setup-token-0123456789abcdef-0123456789';
const SECRET = 'approval-secret-0123456789abcdef-0123456789';
const START = Date.parse('2026-12-17T10:00:00.000Z');
const MINUTE = 60 * 1000;
const OWNER_CHAT = 5550001;
const ORIGIN = 'https://bobo.owner.workers.dev';

const adapters: [string, () => Store][] = [
  ['memory', () => new MemoryStore()],
  ['sql', () => new SqlStore(openSqlite())],
];

interface Sent {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

/** A fake Bot API. `updates` is what getUpdates returns until an offset clears it. */
function fakeTelegram(options: { down?: boolean; username?: string } = {}) {
  const sent: Sent[] = [];
  let updates: unknown[] = [];
  let nextId = 1;
  const state = { down: options.down ?? false };
  // The hub calls fetch with a URL string and a JSON string body.
  const answer = (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit): Response => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const text = typeof init?.body === 'string' ? init.body : '{}';
    const body = JSON.parse(text) as Record<string, unknown>;
    sent.push({ url, method: init?.method ?? 'GET', body });
    if (state.down) throw new TypeError('network down');
    const method = url.slice(url.lastIndexOf('/') + 1);
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (!url.startsWith(`${TELEGRAM_API}/bot${TOKEN}/`)) return Response.json({ ok: false }, { status: 404 });
    if (method === 'getMe') return ok({ id: 123456789, is_bot: true, username: options.username ?? 'owner_bobo_bot' });
    if (method === 'getUpdates') {
      const offset = typeof body['offset'] === 'number' ? body['offset'] : 0;
      updates = updates.filter((update) => (update as { update_id: number }).update_id >= offset);
      return ok(updates);
    }
    if (method === 'sendMessage') return ok({ message_id: 1 });
    return Response.json({ ok: false }, { status: 404 });
  };
  const fetch: typeof globalThis.fetch = (input, init) => {
    try {
      return Promise.resolve(answer(input, init));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  return {
    fetch,
    sent,
    state,
    /** A message to the bot, as Telegram reports it. */
    says(text: string, chat: { id?: unknown; type?: string } = {}, from: { is_bot: boolean } = { is_bot: false }) {
      updates.push({
        update_id: nextId++,
        message: { text, chat: { id: chat.id ?? OWNER_CHAT, type: chat.type ?? 'private' }, from },
      });
    },
    calls: (method: string) => sent.filter((each) => each.url.endsWith(`/${method}`)),
  };
}

function deps(store: Store, telegram: ReturnType<typeof fakeTelegram>, clock = { now: START }): TelegramDeps {
  return { token: TOKEN, store, now: () => new Date(clock.now), fetch: telegram.fetch };
}

const codeOf = (url: string): string => new URL(url).searchParams.get('start') ?? '';

describe('a bot token', () => {
  it('is taken only in the shape @BotFather issues', () => {
    expect(isTelegramToken(TOKEN)).toBe(true);
    for (const bad of [undefined, '', 'replace-me', '123456789', ':AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0', '12a:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0', `${TOKEN}/getMe`, `${TOKEN} `]) {
      expect(isTelegramToken(bad)).toBe(false);
    }
  });
});

for (const [name, make] of adapters) {
  describe(`pairing the owner's chat, in the ${name} store`, () => {
    it('finds the chat that sent the code, keeps it with the hub address, and says hello', async () => {
      const store = make();
      const telegram = fakeTelegram();
      const started = await startPairing(deps(store, telegram));
      expect(started).toEqual({
        ok: true,
        url: expect.stringMatching(/^https:\/\/t\.me\/owner_bobo_bot\?start=[0-9a-f]{32}$/) as string,
        expires_at: new Date(START + PAIR_MS).toISOString(),
      });
      if (!started.ok) return;

      telegram.says('hello');
      telegram.says(`/start ${codeOf(started.url)}`);
      expect(await finishPairing(deps(store, telegram), ORIGIN)).toEqual({ ok: true });

      expect(JSON.parse((await store.kvGet(CHAT_KEY, START)) ?? '')).toEqual({ chat_id: OWNER_CHAT, origin: ORIGIN });
      expect(await store.kvGet(CODE_KEY, START)).toBeUndefined();
      expect(telegram.calls('sendMessage').map((each) => each.body)).toEqual([{ chat_id: OWNER_CHAT, text: PAIRED_TEXT }]);
      // What was read is marked read.
      expect(telegram.calls('getUpdates').at(-1)?.body).toMatchObject({ offset: 3 });
    });

    it('keeps only the hash of the code', async () => {
      const store = make();
      const started = await startPairing(deps(store, fakeTelegram()));
      if (!started.ok) throw new Error('not started');
      const kept = await store.kvGet(CODE_KEY, START);
      expect(kept).toMatch(/^[0-9a-f]{64}$/);
      expect(kept).not.toContain(codeOf(started.url));
    });

    it('takes no chat that did not send the code: another code, a group, a bot, a bare start', async () => {
      const store = make();
      const telegram = fakeTelegram();
      const started = await startPairing(deps(store, telegram));
      if (!started.ok) throw new Error('not started');
      const code = codeOf(started.url);
      telegram.says(`/start ${'0'.repeat(32)}`, { id: 1 });
      telegram.says(`/start ${code}`, { id: 2, type: 'group' });
      telegram.says(`/start ${code}`, { id: 3 }, { is_bot: true });
      telegram.says('/start', { id: 4 });
      telegram.says(`/start ${code} please`, { id: 5 });
      telegram.says(`/start ${code}`, { id: '6' });
      expect(await finishPairing(deps(store, telegram), ORIGIN)).toEqual({ ok: false, error: 'not_found' });
      expect(await store.kvGet(CHAT_KEY, START)).toBeUndefined();

      // The code still works for the owner.
      telegram.says(`/start ${code}`);
      expect(await finishPairing(deps(store, telegram), ORIGIN)).toEqual({ ok: true });
    });

    it('works once, for 15 minutes, and a new start ends the old code', async () => {
      const store = make();
      const telegram = fakeTelegram();
      const clock = { now: START };
      const first = await startPairing(deps(store, telegram, clock));
      const second = await startPairing(deps(store, telegram, clock));
      if (!first.ok || !second.ok) throw new Error('not started');
      telegram.says(`/start ${codeOf(first.url)}`);
      expect(await finishPairing(deps(store, telegram, clock), ORIGIN)).toEqual({ ok: false, error: 'not_found' });

      telegram.says(`/start ${codeOf(second.url)}`);
      clock.now = START + PAIR_MS;
      expect(await finishPairing(deps(store, telegram, clock), ORIGIN)).toEqual({ ok: false, error: 'no_code' });

      clock.now = START;
      const third = await startPairing(deps(store, telegram, clock));
      if (!third.ok) throw new Error('not started');
      telegram.says(`/start ${codeOf(third.url)}`);
      expect(await finishPairing(deps(store, telegram, clock), ORIGIN)).toEqual({ ok: true });
      telegram.says(`/start ${codeOf(third.url)}`, { id: 99 });
      expect(await finishPairing(deps(store, telegram, clock), 'https://elsewhere.example')).toEqual({ ok: false, error: 'no_code' });
      expect(JSON.parse((await store.kvGet(CHAT_KEY, START)) ?? '')).toEqual({ chat_id: OWNER_CHAT, origin: ORIGIN });
    });

    it('of two finishes at once, one keeps the chat', async () => {
      const store = make();
      const telegram = fakeTelegram();
      const started = await startPairing(deps(store, telegram));
      if (!started.ok) throw new Error('not started');
      telegram.says(`/start ${codeOf(started.url)}`);
      const results = await Promise.all([
        finishPairing(deps(store, telegram), ORIGIN),
        finishPairing(deps(store, telegram), ORIGIN),
      ]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(telegram.calls('sendMessage')).toHaveLength(1);
    });

    it('fails without a change when Telegram cannot be reached, and keeps the code', async () => {
      const store = make();
      const telegram = fakeTelegram();
      const started = await startPairing(deps(store, telegram));
      if (!started.ok) throw new Error('not started');
      telegram.says(`/start ${codeOf(started.url)}`);
      telegram.state.down = true;
      expect(await startPairing(deps(store, telegram))).toEqual({ ok: false, error: 'telegram_unreachable' });
      expect(await finishPairing(deps(store, telegram), ORIGIN)).toEqual({ ok: false, error: 'telegram_unreachable' });
      expect(await store.kvGet(CHAT_KEY, START)).toBeUndefined();
      telegram.state.down = false;
      expect(await finishPairing(deps(store, telegram), ORIGIN)).toEqual({ ok: true });
    });

    it('refuses a bot name Telegram should never give', async () => {
      const store = make();
      const telegram = fakeTelegram({ username: 'evil.example/x?start=' });
      expect(await startPairing(deps(store, telegram))).toEqual({ ok: false, error: 'telegram_unreachable' });
      expect(await store.kvGet(CODE_KEY, START)).toBeUndefined();
    });
  });
}

describe('what a notice says', () => {
  const notice: HeldNotice = {
    id: 'm1',
    kind: 'message',
    from: 'duet',
    to: 'grok',
    topic: 'book',
    expires_at: new Date(START + DEFAULT_HOLD_MS).toISOString(),
    allow_path: '/approvals/a',
    deny_path: '/approvals/d',
    links_expire_at: new Date(START + DEFAULT_LINK_MS).toISOString(),
  };

  it('names the sender, the receiver and the topic, and how long the buttons and the message last', () => {
    expect(noticeText(notice, START)).toBe(
      [
        'A message waits for your answer.',
        'From: duet',
        'To: grok',
        'Topic: book',
        '',
        'The buttons work for 15 minutes. After that, they lead you to your hub. With no answer in 24 hours, it is refused.',
      ].join('\n'),
    );
    expect(noticeText({ ...notice, kind: 'reply' }, START)).toMatch(/^A reply waits for your answer\./);
  });

  it('rounds time down, in minutes up to two hours and in hours after', () => {
    expect(span(0)).toBe('1 minute');
    expect(span(MINUTE)).toBe('1 minute');
    expect(span(90 * 1000)).toBe('1 minute');
    expect(span(119 * MINUTE)).toBe('119 minutes');
    expect(span(120 * MINUTE)).toBe('2 hours');
    expect(span(60 * MINUTE * 24)).toBe('24 hours');
  });
});

describe('notices for held messages', () => {
  /** A hub that holds whatsapp to finance, delivers calendar to finance, and tells Telegram. */
  async function running(options: { paired?: boolean; telegram?: ReturnType<typeof fakeTelegram> } = {}) {
    const telegram = options.telegram ?? fakeTelegram();
    const clock = { now: START };
    const kept: Promise<unknown>[] = [];
    let notify: (notice: HeldNotice) => void = () => undefined;
    const hub = await startHub({
      evaluate: tablePolicy({ 'whatsapp>finance:spending': 'ask', 'calendar>finance': 'allow' }),
      approvalSecret: SECRET,
      now: () => new Date(clock.now),
      onHeld: (notice) => {
        notify(notice);
      },
    });
    const telegramDeps: TelegramDeps = {
      ...deps(hub.store, telegram, clock),
      waitUntil: (work) => void kept.push(work),
    };
    notify = telegramNotifier(telegramDeps);
    if (options.paired ?? true) {
      await hub.store.kvPut(CHAT_KEY, JSON.stringify({ chat_id: OWNER_CHAT, origin: ORIGIN }));
    }
    return {
      hub,
      telegram,
      kept,
      async send(from: 'whatsapp' | 'calendar', text: string, topic = 'spending') {
        return call(await connect(hub.app, hub.keys[from]), 'send', { to: 'finance', topic, text });
      },
      settled: () => Promise.all(kept),
    };
  }

  it('sends one notice for a held message, with working buttons and without its text', async () => {
    const t = await running();
    expect((await t.send('calendar', 'Is there budget left?'))['status']).toBe('delivered');
    expect((await t.send('whatsapp', 'gossip', 'gossip'))['status']).toBe('blocked');
    const receipt = await t.send('whatsapp', 'Pay 120 to the plumber at IBAN DE89370400440532013000?');
    expect(receipt['status']).toBe('held');
    await t.settled();

    const notices = t.telegram.calls('sendMessage');
    expect(notices).toHaveLength(1);
    const body = notices[0]?.body ?? {};
    // A notice carries these and nothing else.
    expect(Object.keys(body).sort()).toEqual(['chat_id', 'link_preview_options', 'reply_markup', 'text']);
    expect(body['link_preview_options']).toEqual({ is_disabled: true });
    expect(body['chat_id']).toBe(OWNER_CHAT);
    expect(body['text']).toBe(
      'A message waits for your answer.\nFrom: whatsapp\nTo: finance\nTopic: spending\n\n' +
        'The buttons work for 15 minutes. After that, they lead you to your hub. With no answer in 24 hours, it is refused.',
    );
    expect(JSON.stringify(notices)).not.toMatch(/plumber|IBAN|DE89/);
    expect(notices[0]?.url).toBe(`${TELEGRAM_API}/bot${TOKEN}/sendMessage`);

    const [[allow, deny]] = (body['reply_markup'] as { inline_keyboard: { text: string; url: string }[][] }).inline_keyboard as [[{ text: string; url: string }, { text: string; url: string }]];
    expect(allow.text).toBe('Allow');
    expect(deny.text).toBe('Deny');
    expect(allow.url).toMatch(new RegExp(`^${ORIGIN}/approvals/[A-Za-z0-9_-]+\\.allow\\.\\d+\\.[0-9a-f]{64}$`));
    expect(deny.url).toMatch(new RegExp(`^${ORIGIN}/approvals/[A-Za-z0-9_-]+\\.deny\\.\\d+\\.[0-9a-f]{64}$`));
    // The button opens the page; the owner's press there is the POST.
    const path = new URL(allow.url).pathname;
    const links = approvalLinks(SECRET);
    expect(await links?.read(path.slice('/approvals/'.length), START)).toMatchObject({
      messageId: receipt['message_id'],
      answer: 'allow',
    });
    const pressed = await t.hub.app.fetch(new Request(`http://hub.test${path}`, { method: 'POST' }));
    expect(pressed.status).toBe(200);
    const inbox = await call(await connect(t.hub.app, t.hub.keys.finance), 'inbox');
    expect(inbox['messages']).toHaveLength(2);
  });

  it('sends nothing before the owner has paired a chat', async () => {
    const t = await running({ paired: false });
    expect((await t.send('whatsapp', 'Pay?'))['status']).toBe('held');
    await t.settled();
    expect(t.telegram.sent).toEqual([]);
  });

  it('holds the message all the same when Telegram is down, and does not try again', async () => {
    const telegram = fakeTelegram();
    telegram.state.down = true;
    const t = await running({ telegram });
    const receipt = await t.send('whatsapp', 'Pay?');
    expect(receipt).toMatchObject({ status: 'held', reasons: ['rule'] });
    await t.settled();
    expect(telegram.calls('sendMessage')).toHaveLength(1);
    expect(await t.hub.store.listPending()).toHaveLength(1);
  });

  it('does not make the sender wait for Telegram', async () => {
    let release: () => void = () => undefined;
    const slow = fakeTelegram();
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const telegram = {
      ...slow,
      fetch: (async (input, init) => {
        await gate;
        return slow.fetch(input, init);
      }) as typeof fetch,
    };
    const t = await running({ telegram });
    expect((await t.send('whatsapp', 'Pay?'))['status']).toBe('held');
    expect(t.kept).toHaveLength(1);
    release();
    await t.settled();
    expect(slow.calls('sendMessage')).toHaveLength(1);
  });
});

describe('the Telegram setup routes', () => {
  function setup(telegram?: ReturnType<typeof fakeTelegram>) {
    const store = new MemoryStore();
    const app = createSetup({
      store,
      token: SETUP_TOKEN,
      readRules: () => undefined,
      writeRules: () => undefined,
      now: () => new Date(START),
      ...(telegram === undefined ? {} : { telegram: deps(store, telegram) }),
    });
    const request = (path: string, method = 'POST', token: string | null = SETUP_TOKEN) =>
      app.fetch(
        new Request(`${ORIGIN}${path}`, {
          method,
          headers: token === null ? {} : { authorization: `Bearer ${token}` },
        }),
      );
    return { store, request };
  }

  it('do not exist without a bot token', async () => {
    const { request } = setup();
    for (const [method, path] of [
      ['POST', '/setup/telegram/start'],
      ['POST', '/setup/telegram/finish'],
      ['GET', '/setup/telegram'],
      ['DELETE', '/setup/telegram'],
    ] as const) {
      expect((await request(path, method)).status).toBe(404);
    }
  });

  it('need the setup token', async () => {
    const telegram = fakeTelegram();
    const { request } = setup(telegram);
    expect((await request('/setup/telegram/start', 'POST', null)).status).toBe(401);
    expect((await request('/setup/telegram/start', 'POST', 'wrong')).status).toBe(401);
    expect((await request('/setup/telegram', 'DELETE', null)).status).toBe(401);
    expect(telegram.sent).toEqual([]);
  });

  it('pair, say so, and forget, without ever showing the bot token', async () => {
    const telegram = fakeTelegram();
    const { store, request } = setup(telegram);
    const answers: string[] = [];
    const read = async (response: Response) => {
      const text = await response.text();
      answers.push(text);
      return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
    };

    expect(await read(await request('/setup/telegram', 'GET'))).toEqual({ status: 200, body: { paired: false } });
    expect(await read(await request('/setup/telegram/finish'))).toEqual({ status: 409, body: { error: 'no_code' } });

    const started = await read(await request('/setup/telegram/start'));
    expect(started.status).toBe(200);
    const url = started.body['url'] as string;
    expect(await read(await request('/setup/telegram/finish'))).toEqual({ status: 404, body: { error: 'not_found' } });

    telegram.says(`/start ${codeOf(url)}`);
    expect(await read(await request('/setup/telegram/finish'))).toEqual({ status: 200, body: { ok: true } });
    expect(JSON.parse((await store.kvGet(CHAT_KEY, START)) ?? '')).toEqual({ chat_id: OWNER_CHAT, origin: ORIGIN });
    expect(await read(await request('/setup/telegram', 'GET'))).toEqual({ status: 200, body: { paired: true } });

    expect(await read(await request('/setup/telegram', 'DELETE'))).toEqual({ status: 200, body: { ok: true } });
    expect(await read(await request('/setup/telegram', 'GET'))).toEqual({ status: 200, body: { paired: false } });

    telegram.state.down = true;
    expect(await read(await request('/setup/telegram/start'))).toEqual({ status: 502, body: { error: 'telegram_unreachable' } });

    expect(answers.join('\n')).not.toContain(TOKEN.split(':')[1]);
  });
});
