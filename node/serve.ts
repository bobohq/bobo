// Runs the hub on Node, for local development: `npm run dev`.
//
// Everything is kept in memory. Each start registers the bots listed in the
// rule file, gives each a new key and prints the keys once. Nothing survives a
// restart. It listens on this machine only.
//
// This folder is the only place that may use Node built-ins. It has its own
// tsconfig.json so that Node's types stay out of src/, which must also run on
// Cloudflare Workers.

import { readFile } from 'node:fs/promises';
import process from 'node:process';

import { serve } from '@hono/node-server';

import { botsInRuleFile, createHub, PRODUCT_NAME, registerBot } from '../src/hub';
import { MemoryStore } from '../src/store';

const rulesPath = process.env['HUB_RULES'] ?? 'node/rules.example.json';
const port = Number(process.env['PORT'] ?? '8787');

// The rule file is YAML in the end. Until the YAML loader exists it must be
// written as JSON, which is also valid YAML.
const rules: unknown = JSON.parse(await readFile(rulesPath, 'utf8'));
const store = new MemoryStore();

console.log(`${PRODUCT_NAME}: rules from ${rulesPath}`);
console.log('Keys for this run. They are not stored, and they change on every start:');
for (const bot of botsInRuleFile(rules)) {
  console.log(`  ${bot.id.padEnd(32)} ${await registerBot(store, bot)}`);
}

const app = createHub({ store, loadRules: () => rules });

serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
  console.log(`MCP endpoint: http://127.0.0.1:${String(info.port)}/mcp`);
});
