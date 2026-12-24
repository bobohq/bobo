// A Worker for tests only: it puts the store of a Durable Object on HTTP, so
// that the shared store suite, which runs on Node, can be run against a real
// Durable Object's SQLite storage. It is never deployed: no wrangler config
// names it, and test/worker-store.test.ts starts it with a config of its own.
//
//   POST /?db=<name>        body { method, args } -> calls that Store method,
//                              and says which instance of the object answered
//   POST /?db=<name>&stop   -> throws the object away, keeping its storage,
//                              so the next call opens the store again
//
// Each <name> is its own object with its own database.

import { DurableObject } from 'cloudflare:workers';

import { durableObjectStore, type Store } from '../../src/store';

interface Env {
  STORE: DurableObjectNamespace<StoreObject>;
}

type Call = { [M in keyof Store]: { method: M; args: Parameters<Store[M]> } }[keyof Store];

/** JSON has no Infinity and no NaN. The test sends them under this name. */
const reviveNumbers = (_key: string, value: unknown): unknown =>
  typeof value === 'object' && value !== null && '$number' in value
    ? Number(value.$number)
    : value;

function run(store: Store, call: Call): Promise<unknown> {
  switch (call.method) {
    case 'putBot':
      return store.putBot(...call.args);
    case 'getBot':
      return store.getBot(...call.args);
    case 'listBots':
      return store.listBots();
    case 'saveMessage':
      return store.saveMessage(...call.args);
    case 'getMessage':
      return store.getMessage(...call.args);
    case 'findReply':
      return store.findReply(...call.args);
    case 'listInbox':
      return store.listInbox(...call.args);
    case 'countInbox':
      return store.countInbox(...call.args);
    case 'listUnanswered':
      return store.listUnanswered(...call.args);
    case 'findSent':
      return store.findSent(...call.args);
    case 'heardBack':
      return store.heardBack(...call.args);
    case 'listPending':
      return store.listPending();
    case 'countWaiting':
      return store.countWaiting(...call.args);
    case 'settleMessage':
      return store.settleMessage(...call.args);
    case 'appendLog':
      return store.appendLog(...call.args);
    case 'readLog':
      return store.readLog();
    case 'readLogBackward':
      return store.readLogBackward(...call.args);
    case 'kvGet':
      return store.kvGet(...call.args);
    case 'kvPut':
      return store.kvPut(...call.args);
    case 'kvTake':
      return store.kvTake(...call.args);
    case 'kvDelete':
      return store.kvDelete(...call.args);
    case 'kvList':
      return store.kvList(...call.args);
  }
}

export class StoreObject extends DurableObject<Env> {
  readonly #store: Store;
  /** New each time the object is built, so a test can tell that it was. */
  readonly #instance = crypto.randomUUID();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#store = durableObjectStore(ctx.storage);
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).searchParams.has('stop')) {
      this.ctx.abort('stopped by the test');
    }
    const call = JSON.parse(await request.text(), reviveNumbers) as Call;
    try {
      const result = await run(this.#store, call);
      const instance = this.#instance;
      return Response.json(result === undefined ? { ok: true, instance } : { ok: true, instance, result });
    } catch (error) {
      return Response.json({ ok: false, instance: this.#instance, error: String(error) });
    }
  }
}

export default {
  fetch(request, env): Promise<Response> {
    const name = new URL(request.url).searchParams.get('db');
    if (name === null) return Promise.resolve(new Response('no db', { status: 400 }));
    return env.STORE.get(env.STORE.idFromName(name)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
