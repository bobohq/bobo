// The Cloudflare Workers entry.
//
// The Worker itself does one thing: it hands every request to the one
// Durable Object that is the hub. The hub (`createHub()`), its store and the
// rule file all live in that object, so every bot sees the same state and a
// message is written in one place. Durable Objects keep their data in SQLite.
//
// This folder is the only place that may use Workers-only APIs. It has its
// own tsconfig.json so that Workers types stay out of src/, which must also
// run on Node.

import { DurableObject } from 'cloudflare:workers';

import { createHub } from '../src/hub';
import { createSetup } from '../src/hub/setup';
import { durableObjectStore } from '../src/store';

export interface Env {
  HUB: DurableObjectNamespace<HubObject>;
  /**
   * Secret. While it is set, the owner can use the setup routes with it.
   * Unset, the setup routes do not exist. See CONTRIBUTING.md.
   */
  SETUP_TOKEN?: string;
}

/** There is one hub per deployment, so one object, under one fixed name. */
const HUB_NAME = 'hub';

/** Where the object keeps the rule file, as the JSON text the owner sent. */
const RULES_KEY = 'rules';

export class HubObject extends DurableObject<Env> {
  readonly #hub: { fetch(request: Request): Response | Promise<Response> };
  readonly #setup: { fetch(request: Request): Response | Promise<Response> };
  /** The rule file, parsed once per change. Only this object writes it. */
  #rules: { value: unknown } | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const store = durableObjectStore(ctx.storage);

    // Throws while there is no rule file. The hub then allows nothing.
    const loadRules = (): unknown => {
      if (this.#rules === undefined) {
        const text = ctx.storage.kv.get<string>(RULES_KEY);
        if (text === undefined) throw new Error('no rule file yet');
        this.#rules = { value: JSON.parse(text) };
      }
      return this.#rules.value;
    };
    const saveRules = (rules: unknown): void => {
      ctx.storage.kv.put(RULES_KEY, JSON.stringify(rules));
      this.#rules = undefined;
    };

    this.#hub = createHub({ store, loadRules });
    this.#setup = createSetup({ store, token: env.SETUP_TOKEN, loadRules, saveRules });
  }

  override fetch(request: Request): Response | Promise<Response> {
    const { pathname } = new URL(request.url);
    const app = pathname === '/setup' || pathname.startsWith('/setup/') ? this.#setup : this.#hub;
    return app.fetch(request);
  }
}

export default {
  fetch(request, env): Promise<Response> {
    return env.HUB.get(env.HUB.idFromName(HUB_NAME)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
