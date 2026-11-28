// Runs Workers in the local Workers runtime (workerd), through wrangler's
// test harness, so a test can call them over HTTP. Nothing leaves this
// machine and nothing is deployed. Storage is new for every harness and is
// gone when it closes.
//
// This file is JavaScript because the tests are typechecked without Node's
// types. Its types are in worker.d.ts.

import path from 'node:path';
import process from 'node:process';

import { createTestHarness } from 'wrangler';

const root = path.resolve(import.meta.dirname, '../..');

// The local runtime would otherwise ask Cloudflare for request metadata.
process.env['CLOUDFLARE_CF_FETCH_ENABLED'] ??= 'false';

/** Starts the Workers described by `workers`: wrangler config paths or inline configs. */
export async function startWorkers(workers) {
  const harness = createTestHarness({ root, workers });
  const { url } = await harness.listen();
  return {
    url,
    fetch: (input, init) => harness.fetch(input, init),
    close: () => harness.close(),
  };
}
