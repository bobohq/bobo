// The Cloudflare Workers entry.
//
// The Worker itself does one thing: it hands every request to the one
// Durable Object that is the hub. The hub (`createHub()`), its store and the
// rule file all live in that object, so every bot sees the same state and a
// message is written in one place. The object keeps its data in SQLite.
//
// In the object, the OAuth library stands in front of everything: it signs
// bots in, with a token or a static key, and hands the rest on. See oauth.ts.
//
// This folder is the only place that may use Workers-only APIs. It has its
// own tsconfig.json so that Workers types stay out of src/, which must also
// run on Node.

import { DurableObject } from 'cloudflare:workers';

import { createHub, parseDoorbells, parseRuleFile } from '../src/hub';
import { createSetup } from '../src/hub/setup';
import { isTelegramToken, telegramNotifier, telegramProposalNotifier, type TelegramDeps } from '../src/hub/telegram';
import { durableObjectStore } from '../src/store';
import { oauthHub, type OAuthHub } from './oauth';

export interface Env {
  HUB: DurableObjectNamespace<HubObject>;
  /**
   * Secret. While it is set, the owner can use the setup routes with it.
   * Unset, the setup routes do not exist. See CONTRIBUTING.md.
   */
  SETUP_TOKEN?: string;
  /**
   * Secret. It signs the links with which the owner allows or denies a held
   * message. Unset, or shorter than 32 characters: no link is issued and
   * none is accepted, so a held message stays held until it expires, or
   * until the owner stops all that waits from its bot.
   */
  APPROVAL_SECRET?: string;
  /**
   * Secret. JSON: `{ "<bot id>": { "url": "https://...", "key": "..." } }`.
   * When a message is delivered to one of these bots, the hub calls its URL,
   * so a bot that runs only when something starts it can read its inbox.
   * See `src/hub/doorbell.ts`. Unset: no doorbells.
   */
  DOORBELLS?: string;
  /**
   * Secret. The token of the owner's own Telegram bot, from @BotFather. Set,
   * the hub tells the owner's chat when a message waits for an answer, once
   * the owner has paired it through the setup routes. See
   * `src/hub/telegram.ts`. Unset, or not shaped like a token: no Telegram.
   */
  TELEGRAM_BOT_TOKEN?: string;
}

/** There is one hub per deployment, so one object, under one fixed name. */
const HUB_NAME = 'hub';

/**
 * The address a request came from. Cloudflare sets this header on every
 * request it passes to a Worker, replacing any the client sent.
 */
const clientAddress = (request: Request): string | undefined =>
  request.headers.get('cf-connecting-ip') ?? undefined;

/** Where the object keeps the rule file: the YAML text, as the owner sent it. */
const RULES_KEY = 'rules';

interface App {
  fetch(request: Request): Response | Promise<Response>;
}

export class HubObject extends DurableObject<Env> {
  readonly #oauth: OAuthHub;
  /** The rule file, read once per change. Only this object writes it. */
  #rules: { value: unknown } | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const store = durableObjectStore(ctx.storage);

    const readRules = (): string | undefined => ctx.storage.kv.get<string>(RULES_KEY);
    const writeRules = (text: string): void => {
      ctx.storage.kv.put(RULES_KEY, text);
      this.#rules = undefined;
    };
    // Throws while there is no rule file that can be read. The hub then
    // allows nothing.
    const loadRules = (): unknown => {
      if (this.#rules === undefined) {
        const text = readRules();
        if (text === undefined) throw new Error('no rule file yet');
        const parsed = parseRuleFile(text);
        if (!parsed.ok) throw new Error('the stored rule file cannot be read');
        this.#rules = { value: parsed.rules };
      }
      return this.#rules.value;
    };

    const approvalSecret = env.APPROVAL_SECRET;
    const keepAlive = (work: Promise<unknown>): void => {
      ctx.waitUntil(work);
    };
    const telegram: TelegramDeps | undefined = isTelegramToken(env.TELEGRAM_BOT_TOKEN)
      ? { token: env.TELEGRAM_BOT_TOKEN, store, now: () => new Date(), waitUntil: keepAlive }
      : undefined;
    const hub = createHub({
      store,
      loadRules,
      approvalSecret,
      doorbells: parseDoorbells(env.DOORBELLS),
      readRulesText: readRules,
      writeRules,
      ...(telegram === undefined
        ? {}
        : { onHeld: telegramNotifier(telegram), onProposal: telegramProposalNotifier(telegram), telegram }),
      clientAddress,
      waitUntil: keepAlive,
    });
    const setup: App = createSetup({
      store,
      // Windows PowerShell can put a byte order mark before what it pipes to
      // `wrangler secret put`. Nobody can see it, and no token has one.
      token: env.SETUP_TOKEN?.replace(/^\uFEFF/, ''),
      readRules,
      writeRules,
      approvalSecret,
      disconnect: (bot, origin) => this.#oauth.disconnect(bot, origin),
      ...(telegram === undefined ? {} : { telegram }),
      clientAddress,
    });
    this.#oauth = oauthHub({
      store,
      hub,
      loadRules,
      clientAddress,
      rest: (request) => {
        const { pathname } = new URL(request.url);
        const app = pathname === '/setup' || pathname.startsWith('/setup/') ? setup : hub;
        return app.fetch(request);
      },
      waitUntil: (work) => {
        ctx.waitUntil(work);
      },
    });
  }

  override fetch(request: Request): Promise<Response> {
    return this.#oauth.fetch(request);
  }
}

export default {
  fetch(request, env): Promise<Response> {
    return env.HUB.get(env.HUB.idFromName(HUB_NAME)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
