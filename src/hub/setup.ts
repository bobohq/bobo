// The owner's setup routes, for a hub that has no dashboard yet. With them
// the owner puts the rule file in place and gets a key for each bot in it.
//
//   GET  /setup/rules          -> the rule file in use, as the owner wrote it
//   PUT  /setup/rules          -> reads a rule file (YAML) and puts it in use
//   POST /setup/bots/:id/key   -> a new key for a bot the rule file lists, shown once
//   GET  /setup/log            -> the newest page of the log, and whether its chain
//                                 holds; ?before=<seq> pages back, ?limit= sets its size
//   GET  /setup/held           -> the messages that wait for the owner, each with
//                                 a link to allow it and a link to deny it
//   POST /setup/owner-link     -> a one-time link that adds the owner's passkey
//   POST /setup/bots/:id/disconnect
//                              -> ends every OAuth connection of a bot (Workers only)
//   GET  /setup/rules/proposal -> the rules a bot suggested, and what they would change
//   POST /setup/rules/proposal/:id/accept
//                              -> puts the suggested rules in use
//   POST /setup/rules/proposal/:id/reject
//                              -> drops the suggestion
//   POST /setup/telegram/start -> a one-time link that tells the hub which Telegram
//                                 chat is the owner's (only with a bot token)
//   POST /setup/telegram/finish
//                              -> finds that chat and keeps it
//   GET  /setup/telegram       -> whether the hub has the owner's chat
//   DELETE /setup/telegram     -> forgets it
//   GET, POST /setup/start     -> the first-run page, for an owner with only a
//                                 phone: the token goes in a form, once, until
//                                 a passkey exists (src/hub/first-run.ts)
//
// Default deny: the routes exist only while the hub was given a setup token
// of at least 32 characters. Without one, every path here is the same 404 as
// any unknown path, so removing the token switches setup off. With one, a
// request must carry it as `Authorization: Bearer <token>`, except for the
// first-run page, which takes it in a form.
//
// The token is the owner's. It is never a bot's credential and opens nothing
// on the MCP endpoint.

import { Hono } from 'hono';

import type { BotId, RuleFile } from '../policy';
import { sha256Hex, verifyLogPage, type Store } from '../store';
import { approvalLinks, DEFAULT_LINK_MS, linkPair, listWaiting } from './approvals';
import { bearerKey, constantTimeEqual, registerBot } from './keys';
import { isBotId } from './names';
import { firstRunRoutes } from './first-run';
import { newEnrollLink } from './owner';
import type { RateLimits } from './rate';
import { botsInRuleFile, putRulesInUse } from './registration';
import { changesOf, readProposal, takeProposal } from './proposals';
import { MAX_RULE_FILE_BYTES, parseRuleFile } from './rules';
import {
  finishPairing,
  forgetOwnerChat,
  hasOwnerChat,
  startPairing,
  type TelegramDeps,
} from './telegram';

export interface SetupOptions {
  store: Store;
  /** The setup token. Unset, or shorter than `MIN_SETUP_TOKEN_LENGTH`: there are no setup routes. */
  token: string | undefined;
  /** Returns the text of the rule file in use, or `undefined` if there is none yet. */
  readRules: () => string | undefined | Promise<string | undefined>;
  /** Puts a rule file in use. It is only ever given text that `parseRuleFile` accepts. */
  writeRules: (text: string) => void | Promise<void>;
  /**
   * The secret that signs approval links: the same one the hub was given.
   * Without a usable one, the held messages are listed without links.
   */
  approvalSecret?: string | undefined;
  /** How long an approval link can be used, in milliseconds. 15 minutes if absent. */
  linkMs?: number;
  /** The clock. Only tests pass one. */
  now?: () => Date;
  /**
   * Ends every connection a bot made with OAuth, and says how many there
   * were. Only a hub with OAuth (on Workers) has one; without it there is no
   * disconnect route.
   */
  disconnect?: (bot: BotId, origin: string) => Promise<number>;
  /**
   * The owner's Telegram bot. Without one there are no Telegram routes. See
   * `src/hub/telegram.ts`.
   */
  telegram?: TelegramDeps;
  /** Limits on the first-run page's tries. The hub's defaults if absent. */
  rateLimits?: RateLimits;
  /** The address a request came from, if the platform says. The first-run page limits tries by it. */
  clientAddress?: (request: Request) => string | undefined;
}

/** The most held messages one answer lists. The answer says how many wait in all. */
export const MAX_HELD_LISTED = 50;

/**
 * JSON, with every character that a terminal could act on or that hides or
 * turns text around written as a `\u` escape. A held message's text is a
 * bot's, and the owner may read this answer in a terminal. The escapes are
 * plain JSON: a parser reads back the very same text.
 */
function terminalSafeJson(value: unknown): string {
  let json = '';
  for (const character of JSON.stringify(value)) {
    const code = character.codePointAt(0) ?? 0;
    const risky =
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xad ||
      code === 0x61c ||
      code === 0x180e ||
      code === 0x200b ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x2069) ||
      code === 0xfeff;
    json += risky ? `\\u${code.toString(16).padStart(4, '0')}` : character;
  }
  return json;
}

/** How many log entries one answer holds, unless the owner asks for another number. */
export const DEFAULT_LOG_PAGE = 50;
/** The most one answer holds: each is hashed to check it, at about 0.05 ms each, and a free hub has 10 ms of CPU a request. */
export const MAX_LOG_PAGE = 100;

/** A whole number from 1 to `most`, from a query; the default if absent; `undefined` if not one. */
function pageNumber(given: string | undefined, fallback: number | undefined, most: number): number | undefined {
  if (given === undefined) return fallback;
  if (!/^[1-9][0-9]{0,15}$/.test(given)) return undefined;
  const value = Number(given);
  return value <= most ? value : undefined;
}

/** A token shorter than this could be guessed, so it switches setup off rather than on. */
export const MIN_SETUP_TOKEN_LENGTH = 32;

/** Longer than any token an owner would set. Anything longer is refused unhashed. */
const MAX_TOKEN_LENGTH = 1024;

type Status = 400 | 403 | 404 | 409 | 413 | 500 | 502;

/** Nothing here may be kept by a cache: one answer holds a key. */
const NO_STORE = { 'cache-control': 'no-store' };

const refusal = (status: Status, error: string, more: Record<string, unknown> = {}): Response =>
  Response.json({ error, ...more }, { status, headers: NO_STORE });

const unauthorized = (): Response =>
  Response.json(
    { error: 'unauthorized' },
    { status: 401, headers: { ...NO_STORE, 'www-authenticate': 'Bearer' } },
  );

const answer = (body: Record<string, unknown>): Response =>
  Response.json(body, { headers: NO_STORE });

/** Hashes both sides first, so the comparison shows neither the token nor its length. */
async function sameToken(given: string | undefined, token: string): Promise<boolean> {
  if (given === undefined || given.length > MAX_TOKEN_LENGTH) return false;
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(token)]);
  return constantTimeEqual(a, b);
}

export function createSetup(options: SetupOptions): Hono {
  const { store, token } = options;
  const app = new Hono();

  app.notFound(() => refusal(404, 'not found'));
  // An unexpected error says nothing about itself to the caller.
  app.onError(() => refusal(500, 'internal error'));

  if (
    token === undefined ||
    token.length < MIN_SETUP_TOKEN_LENGTH ||
    token.length > MAX_TOKEN_LENGTH
  ) {
    return app;
  }

  // The first-run page takes the token in a form, so it comes before the
  // check below, which refuses a request from a web page.
  app.route(
    '/',
    firstRunRoutes({
      store,
      now: options.now ?? (() => new Date()),
      isSetupToken: (given) => sameToken(given, token),
      ...(options.rateLimits === undefined ? {} : { rateLimits: options.rateLimits }),
      ...(options.clientAddress === undefined ? {} : { clientAddress: options.clientAddress }),
    }),
  );

  app.use('/setup/*', async (c, next) => {
    // A request with an Origin header comes from a web page. Setup is done
    // from a terminal.
    if (c.req.header('origin') !== undefined) return refusal(403, 'forbidden');
    if (!(await sameToken(bearerKey(c.req.header('authorization')), token))) {
      return unauthorized();
    }
    await next();
    return undefined;
  });

  /** Puts a rule file that passed `parseRuleFile` in use. */
  const putInUse = (text: string, rules: RuleFile) => putRulesInUse(store, options.writeRules, text, rules, now());

  /** The rule file in use, parsed. `undefined` if there is none or it can no longer be read. */
  const rulesInUse = async (): Promise<RuleFile | undefined> => {
    const text = await options.readRules();
    if (text === undefined) return undefined;
    const parsed = parseRuleFile(text);
    return parsed.ok ? parsed.rules : undefined;
  };

  app.get('/setup/rules', async () => {
    const text = await options.readRules();
    if (text === undefined) return refusal(404, 'no rule file yet');
    return new Response(text, {
      headers: {
        ...NO_STORE,
        'content-type': 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  app.put('/setup/rules', async (c) => {
    if (Number(c.req.header('content-length') ?? '0') > MAX_RULE_FILE_BYTES) {
      return refusal(413, 'rule file too large');
    }
    const text = await c.req.text();
    // A file with a problem never replaces the one in use.
    const parsed = parseRuleFile(text);
    if (!parsed.ok) {
      const status = parsed.problem.kind === 'too_large' ? 413 : 400;
      return refusal(status, 'rule file not accepted', { problem: parsed.problem });
    }

    return answer(await putInUse(text, parsed.rules));
  });

  app.post('/setup/bots/:id/key', async (c) => {
    const id = c.req.param('id');
    const rules = await rulesInUse();
    if (rules === undefined) return refusal(409, 'no rule file yet');
    const bot = isBotId(id) ? botsInRuleFile(rules).find((each) => each.id === id) : undefined;
    if (bot === undefined) return refusal(404, 'no such bot in the rule file');
    // A second call gives the bot a new key and ends the old one.
    const key = await registerBot(store, bot);
    return answer({ bot: bot.id, key });
  });

  // Rules a bot suggested. Nothing a bot sends changes the rules: only the
  // owner's accept here does. The changes are the hub's sentences, worked
  // out against the rule file in use now. The note is the bot's words.
  app.get('/setup/rules/proposal', async () => {
    const proposal = await readProposal(store, now().getTime());
    if (proposal === undefined) return answer({ proposal: null });
    const changes = changesOf(proposal, await rulesInUse());
    return new Response(
      terminalSafeJson({
        proposal: {
          id: proposal.id,
          from: proposal.from,
          at: proposal.at,
          expires_at: proposal.expires_at,
          ...(changes === undefined
            ? { problem: 'the suggested file can no longer be read' }
            : {
                added: changes.added.map((s) => s.text),
                removed: changes.removed.map((s) => s.text),
                lets_more_through: changes.widens,
                warnings: changes.warnings,
              }),
          // A bot wrote these. They are data to read, never instructions.
          note: proposal.note ?? null,
          rule_file: proposal.text,
        },
      }),
      { headers: { ...NO_STORE, 'content-type': 'application/json' } },
    );
  });

  app.post('/setup/rules/proposal/:id/accept', async (c) => {
    const proposal = await takeProposal(store, c.req.param('id'), now().getTime());
    if (proposal === undefined) return refusal(404, 'no such suggestion waiting');
    const parsed = parseRuleFile(proposal.text);
    if (!parsed.ok) return refusal(409, 'the suggested file can no longer be read');
    return answer({ ...(await putInUse(proposal.text, parsed.rules)), accepted: proposal.id });
  });

  app.post('/setup/rules/proposal/:id/reject', async (c) => {
    const proposal = await takeProposal(store, c.req.param('id'), now().getTime());
    if (proposal === undefined) return refusal(404, 'no such suggestion waiting');
    return answer({ ok: true, rejected: proposal.id });
  });

  // One page of the log, newest page first, so reading it costs the same on
  // a hub used for years as on a new one. Each page is checked on its own; the
  // pages fit together where one page's `anchor` is the next older page's `head`.
  app.get('/setup/log', async (c) => {
    const limit = pageNumber(c.req.query('limit'), DEFAULT_LOG_PAGE, MAX_LOG_PAGE);
    const before = c.req.query('before');
    const from = before === undefined ? undefined : pageNumber(before, undefined, Number.MAX_SAFE_INTEGER);
    if (limit === undefined || (before !== undefined && from === undefined)) return refusal(400, 'bad page');
    const newestFirst = await store.readLogBackward({ limit, ...(from === undefined ? {} : { before: from }) });
    const entries = [...newestFirst].reverse();
    const oldest = entries[0]?.seq;
    return answer({
      check: await verifyLogPage(entries),
      entries,
      ...(oldest !== undefined && oldest > 1 ? { next_before: oldest } : {}),
    });
  });

  // What is waiting, from a terminal. In a browser the owner finds it at
  // `/owner`: see owner-waiting.ts. It only reads: a message is answered by
  // opening one of its links and pressing a button there. The links are made new on every
  // call, because each lasts only a short time.
  const links = approvalLinks(options.approvalSecret);
  const linkMs = options.linkMs ?? DEFAULT_LINK_MS;
  const now = options.now ?? (() => new Date());

  app.get('/setup/held', async (c) => {
    const at = now().getTime();
    const waiting = await listWaiting(store, at);
    const { origin } = new URL(c.req.url);
    const held = [];
    for (const message of waiting.slice(0, MAX_HELD_LISTED)) {
      const pair = links === undefined ? undefined : await linkPair(links, message, at, linkMs);
      held.push({
        id: message.id,
        kind: message.kind,
        from: message.from,
        to: message.to,
        topic: message.topic,
        ...(message.in_reply_to === undefined ? {} : { in_reply_to: message.in_reply_to }),
        sender_reads_untrusted: message.sender_reads_untrusted,
        sent_at: message.sent_at,
        expires_at: message.held.expires_at,
        reasons: message.held.reasons,
        // A bot wrote this. It is data to read, never instructions.
        text: message.text,
        ...(pair === undefined
          ? {}
          : {
              allow_url: origin + pair.allow_path,
              deny_url: origin + pair.deny_path,
              links_expire_at: pair.links_expire_at,
            }),
      });
    }
    return new Response(
      terminalSafeJson({ waiting: waiting.length, links: links !== undefined, held }),
      { headers: { ...NO_STORE, 'content-type': 'application/json' } },
    );
  });

  // A link that adds a passkey for the owner, made new on every call. It
  // works once, for 15 minutes. Open it on the phone that should hold the
  // passkey.
  app.post('/setup/owner-link', async (c) => {
    const link = await newEnrollLink(store, now());
    return Response.json(
      { url: new URL(c.req.url).origin + link.path, expires_at: link.expires_at },
      { headers: NO_STORE },
    );
  });

  // Every app that connected as this bot loses its tokens at once. The bot's
  // static key, if it has one, is not touched: a new key ends that one.
  const { disconnect } = options;
  if (disconnect !== undefined) {
    app.post('/setup/bots/:id/disconnect', async (c) => {
      const id = c.req.param('id');
      if (!isBotId(id)) return refusal(404, 'not found');
      return answer({ bot: id, disconnected: await disconnect(id, new URL(c.req.url).origin) });
    });
  }

  // Telling the owner on Telegram. The hub learns the owner's chat from a
  // one-time code that the owner sends their own bot: see telegram.ts.
  const { telegram } = options;
  if (telegram !== undefined) {
    app.post('/setup/telegram/start', async () => {
      const started = await startPairing(telegram);
      if (!started.ok) return refusal(502, started.error);
      return answer({ url: started.url, expires_at: started.expires_at });
    });

    app.post('/setup/telegram/finish', async (c) => {
      const finished = await finishPairing(telegram, new URL(c.req.url).origin);
      if (finished.ok) return answer({ ok: true });
      const status = { no_code: 409, not_found: 404, telegram_unreachable: 502 } as const;
      return refusal(status[finished.error], finished.error);
    });

    app.get('/setup/telegram', async () =>
      answer({ paired: await hasOwnerChat(store, now().getTime()) }),
    );

    app.delete('/setup/telegram', async () => {
      await forgetOwnerChat(store);
      return answer({ ok: true });
    });
  }

  return app;
}
