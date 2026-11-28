// The owner's setup routes, for a hub that has no dashboard yet. With them
// the owner puts the rule file in place and gets a key for each bot in it.
//
//   GET  /setup/rules          -> the rule file in use, as the owner wrote it
//   PUT  /setup/rules          -> reads a rule file (YAML) and puts it in use
//   POST /setup/bots/:id/key   -> a new key for a bot the rule file lists, shown once
//   GET  /setup/log            -> the log, and whether its chain holds
//
// Default deny: the routes exist only while the hub was given a setup token
// of at least 32 characters. Without one, every path here is the same 404 as
// any unknown path, so removing the token switches setup off. With one, a
// request must carry it as `Authorization: Bearer <token>`.
//
// The token is the owner's. It is never a bot's credential and opens nothing
// on the MCP endpoint.

import { Hono } from 'hono';

import type { RuleFile } from '../policy';
import { sha256Hex, verifyLog, type Store } from '../store';
import { bearerKey, constantTimeEqual, registerBot } from './keys';
import { isBotId } from './names';
import { botsInRuleFile } from './registration';
import { MAX_RULE_FILE_BYTES, parseRuleFile } from './rules';

export interface SetupOptions {
  store: Store;
  /** The setup token. Unset, or shorter than `MIN_SETUP_TOKEN_LENGTH`: there are no setup routes. */
  token: string | undefined;
  /** Returns the text of the rule file in use, or `undefined` if there is none yet. */
  readRules: () => string | undefined | Promise<string | undefined>;
  /** Puts a rule file in use. It is only ever given text that `parseRuleFile` accepts. */
  writeRules: (text: string) => void | Promise<void>;
}

/** A token shorter than this could be guessed, so it switches setup off rather than on. */
export const MIN_SETUP_TOKEN_LENGTH = 32;

/** Longer than any token an owner would set. Anything longer is refused unhashed. */
const MAX_TOKEN_LENGTH = 1024;

type Status = 400 | 403 | 404 | 409 | 413 | 500;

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

    await options.writeRules(text);

    // A bot's facts are kept with its key as well. Bring them in line with
    // the file, so the hub and the policy describe each bot the same way.
    const registered = new Map((await store.listBots()).map((bot) => [bot.id, bot]));
    const listed = botsInRuleFile(parsed.rules);
    for (const { id, facts } of listed) {
      const bot = registered.get(id);
      if (bot !== undefined) await store.putBot({ ...bot, facts });
    }
    return answer({
      ok: true,
      bots: listed.map(({ id }) => ({ id, has_key: registered.has(id) })),
    });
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

  app.get('/setup/log', async () => {
    const entries = await store.readLog();
    return answer({ check: await verifyLog(entries), entries });
  });

  return app;
}
