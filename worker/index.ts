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
   * none is accepted, so a held message stays held until it expires.
   */
  APPROVAL_SECRET?: string;
  /**
   * Secret. JSON: `{ "<bot id>": { "url": "https://...", "key": "..." } }`.
   * When a message is delivered to one of these bots, the hub calls its URL,
   * so a bot that runs only when something starts it can read its inbox.
   * See `src/hub/doorbell.ts`. Unset: no doorbells.
   */
  DOORBELLS?: string;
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
    const hub = createHub({
      store,
      loadRules,
      approvalSecret,
      doorbells: parseDoorbells(env.DOORBELLS),
      clientAddress,
      waitUntil: (work) => {
        ctx.waitUntil(work);
      },
    });
    const setup: App = createSetup({
      store,
      token: env.SETUP_TOKEN,
      readRules,
      writeRules,
      approvalSecret,
      disconnect: (bot, origin) => this.#oauth.disconnect(bot, origin),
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
