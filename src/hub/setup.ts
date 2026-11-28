// The owner's setup routes, for a hub that has no dashboard yet. With them
// the owner puts the rule file in place and gets a key for each bot in it.
//
//   GET  /setup/rules          -> the rule file in use
//   PUT  /setup/rules          -> checks a rule file and puts it in use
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

import { checkRuleFile } from '../policy';
import { sha256Hex, verifyLog, type Store } from '../store';
import { bearerKey, constantTimeEqual, registerBot } from './keys';
import { isBotId } from './names';
import { botsInRuleFile } from './registration';

export interface SetupOptions {
  store: Store;
  /** The setup token. Unset, or shorter than `MIN_SETUP_TOKEN_LENGTH`: there are no setup routes. */
  token: string | undefined;
  /** Returns the rule file in use, parsed. Throws if there is none. */
  loadRules: () => unknown;
  /** Puts a rule file in use. It is only ever given one the policy accepts. */
  saveRules: (rules: unknown) => void | Promise<void>;
  /** The largest rule file read, in bytes. */
  maxRulesBytes?: number;
}

/** A token shorter than this could be guessed, so it switches setup off rather than on. */
export const MIN_SETUP_TOKEN_LENGTH = 32;

export const DEFAULT_MAX_RULES_BYTES = 256 * 1024;

type Status = 400 | 403 | 404 | 409 | 413 | 500;

const NO_STORE = { 'cache-control': 'no-store' };

const refusal = (status: Status, error: string, more: Record<string, string> = {}): Response =>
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
  if (given === undefined || given.length > 4 * 1024) return false;
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(token)]);
  return constantTimeEqual(a, b);
}

export function createSetup(options: SetupOptions): Hono {
  const { store, token } = options;
  const maxRulesBytes = options.maxRulesBytes ?? DEFAULT_MAX_RULES_BYTES;
  const app = new Hono();

  app.notFound(() => refusal(404, 'not found'));
  app.onError(() => refusal(500, 'internal error'));

  if (token === undefined || token.length < MIN_SETUP_TOKEN_LENGTH) return app;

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

  const rulesInUse = async (): Promise<unknown> => {
    try {
      return await options.loadRules();
    } catch {
      return undefined;
    }
  };

  app.get('/setup/rules', async () => {
    const rules = await rulesInUse();
    return rules === undefined ? refusal(404, 'no rule file yet') : answer({ rules });
  });

  app.put('/setup/rules', async (c) => {
    if (Number(c.req.header('content-length') ?? '0') > maxRulesBytes) {
      return refusal(413, 'rule file too large');
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > maxRulesBytes) {
      return refusal(413, 'rule file too large');
    }
    let rules: unknown;
    try {
      rules = JSON.parse(text);
    } catch {
      return refusal(400, 'rule file is not JSON');
    }
    // An invalid file never replaces the one in use.
    const check = checkRuleFile(rules);
    if (!check.ok) return refusal(400, 'rule file is not valid', { path: check.path });

    await options.saveRules(rules);

    // A bot's facts are kept with its key as well. Bring them in line with
    // the file, so the hub and the policy describe each bot the same way.
    const registered = new Map((await store.listBots()).map((bot) => [bot.id, bot]));
    const listed = botsInRuleFile(rules);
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
    if (!isBotId(id)) return refusal(404, 'no such bot in the rule file');
    const rules = await rulesInUse();
    if (rules === undefined) return refusal(409, 'no rule file yet');
    const bot = botsInRuleFile(rules).find((each) => each.id === id);
    if (bot === undefined) return refusal(404, 'no such bot in the rule file');
    // A second call gives the bot a new key and ends the old one.
    const key = await registerBot(store, bot);
    return answer({ bot: id, key });
  });

  app.get('/setup/log', async () => {
    const entries = await store.readLog();
    return answer({ check: await verifyLog(entries), entries });
  });

  return app;
}
