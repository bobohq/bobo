// Pairing Telegram from the owner's setup page (src/hub/owner-setup.ts), on a
// phone. What must hold: only the owner, signed in, from a page of this hub,
// can pair, finish or stop; the chat kept is the one that sent the code; a
// link the page shows again is only one the hub could have made; and a hub
// with no Telegram bot token says so and has no such routes.

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, SESSION_COOKIE } from '../src/hub/index';
import { SETUP_PAGE_PATH } from '../src/hub/owner-setup';
import { parseRuleFile } from '../src/hub/rules';
import { CHAT_KEY, PAIRED_TEXT, TELEGRAM_API, type TelegramDeps } from '../src/hub/telegram';
import { MemoryStore } from '../src/store/index';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'http://hub.test';
const START = Date.parse('2026-12-19T10:00:00.000Z');
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const OWNER_CHAT = 4242;
const RULES = `bots:
  duet:  { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
rules: []
`;

/** A fake Bot API: getMe, getUpdates (cleared by an offset) and sendMessage. */
function fakeTelegram() {
  const state = { down: false, updates: [] as { update_id: number; message: unknown }[], next: 1 };
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>;
    const method = url.slice(url.lastIndexOf('/') + 1);
    sent.push({ method, body });
    if (state.down) return Promise.reject(new TypeError('network down'));
    const ok = (result: unknown) => Promise.resolve(Response.json({ ok: true, result }));
    if (!url.startsWith(`${TELEGRAM_API}/bot${TOKEN}/`)) return Promise.resolve(Response.json({ ok: false }));
    if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'owner_bobo_bot' });
    if (method === 'getUpdates') {
      const offset = typeof body['offset'] === 'number' ? body['offset'] : 0;
      state.updates = state.updates.filter((update) => update.update_id >= offset);
      return ok(state.updates);
    }
    if (method === 'sendMessage') return ok({ message_id: 1 });
    return Promise.resolve(Response.json({ ok: false }));
  };
  return {
    fetch,
    state,
    sent,
    says(text: string, chat = OWNER_CHAT) {
      state.updates.push({
        update_id: state.next++,
        message: { text, chat: { id: chat, type: 'private' }, from: { is_bot: false } },
      });
    },
  };
}

function world(options: { withTelegram?: boolean } = {}) {
  const clock = { now: START };
  const now = () => new Date(clock.now);
  const store = new MemoryStore();
  const bot = fakeTelegram();
  const telegram: TelegramDeps = { token: TOKEN, store, now, fetch: bot.fetch };
  const app = createHub({
    store,
    now,
    loadRules: () => {
      const parsed = parseRuleFile(RULES);
      return parsed.ok ? parsed.rules : undefined;
    },
    readRulesText: () => RULES,
    writeRules: () => undefined,
    ...(options.withTelegram === false ? {} : { telegram }),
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

  const page = async (cookie: string) => (await fetch(SETUP_PAGE_PATH, { headers: { cookie } })).text();
  const chat = async () => store.kvGet(CHAT_KEY, clock.now);

  return { bot, clock, fetch, signIn, post, page, chat };
}

const linkOf = (html: string): string => {
  const link = /<a class="button main" href="(https:\/\/t\.me\/[^"]+)">Open Telegram<\/a>/.exec(html)?.[1];
  if (link === undefined) throw new Error('no pairing link on the page');
  return link;
};
const codeOf = (link: string): string => new URL(link).searchParams.get('start') ?? '';

describe('Telegram on the owner setup page', () => {
  it('pairs the chat that pressed Start, from the phone, and says hello there', async () => {
    const { bot, signIn, post, page, chat } = world();
    const cookie = await signIn();
    expect(await page(cookie)).toContain('<button type="submit">Pair Telegram</button>');

    const started = await post(`${SETUP_PAGE_PATH}/telegram/start`, {}, { cookie });
    expect(started.status).toBe(200);
    const link = linkOf(await started.text());
    expect(link).toMatch(/^https:\/\/t\.me\/owner_bobo_bot\?start=[0-9a-f]{32}$/);

    bot.says('hello', 1111);
    bot.says(`/start ${codeOf(link)}`);
    const done = await post(`${SETUP_PAGE_PATH}/telegram/finish`, { link }, { cookie });
    expect(done.status).toBe(200);
    const html = await done.text();
    expect(html).toContain('<p>Telegram is paired. Your bobo bot said hello there.</p>');
    expect(html).toContain('<button type="submit">Stop notices</button>');
    expect(JSON.parse((await chat()) ?? '')).toEqual({ chat_id: OWNER_CHAT, origin: ORIGIN });
    expect(bot.sent.filter((each) => each.method === 'sendMessage').map((each) => each.body)).toEqual([
      { chat_id: OWNER_CHAT, text: PAIRED_TEXT },
    ]);
  });

  it('shows the same link again until Start is pressed, but only a link the hub could have made', async () => {
    const { bot, signIn, post, chat } = world();
    const cookie = await signIn();
    const link = linkOf(await (await post(`${SETUP_PAGE_PATH}/telegram/start`, {}, { cookie })).text());

    const early = await post(`${SETUP_PAGE_PATH}/telegram/finish`, { link }, { cookie });
    expect(early.status).toBe(409);
    const html = await early.text();
    expect(html).toContain('Your bobo bot has not had Start from you yet.');
    expect(linkOf(html)).toBe(link);

    for (const odd of ['https://evil.example/?start=00', 'javascript:alert(1)', `${link}&x=1`, `http://t.me/a${link}`]) {
      const answer = await (await post(`${SETUP_PAGE_PATH}/telegram/finish`, { link: odd }, { cookie })).text();
      expect(answer, odd).not.toContain('Open Telegram');
      expect(answer).not.toContain('evil.example');
    }

    bot.says(`/start ${codeOf(link)}`);
    expect((await post(`${SETUP_PAGE_PATH}/telegram/finish`, { link }, { cookie })).status).toBe(200);
    expect(await chat()).toBeDefined();
    // The code is used up: a second Done says the link ran out.
    const again = await post(`${SETUP_PAGE_PATH}/telegram/finish`, { link }, { cookie });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain('That pairing link ran out or was used.');
  });

  it('says when Telegram does not answer, and keeps nothing', async () => {
    const { bot, signIn, post, chat } = world();
    const cookie = await signIn();
    bot.state.down = true;
    const started = await post(`${SETUP_PAGE_PATH}/telegram/start`, {}, { cookie });
    expect(started.status).toBe(502);
    expect(await started.text()).toContain('Telegram did not answer');
    expect(await chat()).toBeUndefined();
  });

  it('stops notices only when the owner ticks that they stop', async () => {
    const { bot, signIn, post, page, chat } = world();
    const cookie = await signIn();
    const link = linkOf(await (await post(`${SETUP_PAGE_PATH}/telegram/start`, {}, { cookie })).text());
    bot.says(`/start ${codeOf(link)}`);
    await post(`${SETUP_PAGE_PATH}/telegram/finish`, { link }, { cookie });

    expect((await post(`${SETUP_PAGE_PATH}/telegram/stop`, {}, { cookie })).status).toBe(400);
    expect(await chat()).toBeDefined();
    const stopped = await post(`${SETUP_PAGE_PATH}/telegram/stop`, { stop: 'yes' }, { cookie });
    expect(stopped.status).toBe(200);
    expect(await stopped.text()).toContain('<p>Notices on Telegram are off.</p>');
    expect(await chat()).toBeUndefined();
    expect(await page(cookie)).toContain('<button type="submit">Pair Telegram</button>');
  });

  it('takes a form only from the owner, signed in, on a page of this hub', async () => {
    const { bot, signIn, post, chat, clock } = world();
    const cookie = await signIn();
    const link = linkOf(await (await post(`${SETUP_PAGE_PATH}/telegram/start`, {}, { cookie })).text());
    bot.says(`/start ${codeOf(link)}`);
    const tries: [string, Record<string, string>][] = [
      [`${SETUP_PAGE_PATH}/telegram/start`, {}],
      [`${SETUP_PAGE_PATH}/telegram/finish`, { link }],
      [`${SETUP_PAGE_PATH}/telegram/stop`, { stop: 'yes' }],
    ];
    const calls = bot.sent.length;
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
    // None of them reached Telegram or kept a chat.
    expect(bot.sent.length).toBe(calls);
    expect(await chat()).toBeUndefined();
  });

  it('says notices are off, and how to turn them on, where the hub has no bot token', async () => {
    const { signIn, post, page } = world({ withTelegram: false });
    const cookie = await signIn();
    const html = await page(cookie);
    expect(html).toContain('<h2>Notices on Telegram</h2>');
    expect(html).toContain('Your hub has no Telegram bot token');
    expect(html).not.toContain('/telegram/');
    expect((await post(`${SETUP_PAGE_PATH}/telegram/start`, {}, { cookie })).status).toBe(404);
  });
});
