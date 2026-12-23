// Runs the hub on Node, for local development: `npm run dev`.
//
// Everything is kept in memory. Each start registers the bots listed in the
// rule file, gives each a new key and prints the keys once. Nothing survives a
// restart. It listens on this machine only.
//
// When a message is held for the owner, it prints two links: open one in a
// browser to allow the message, or the other to deny it. The secret that
// signs them is made new on every start.
//
// This folder is the only place that may use Node built-ins. It has its own
// tsconfig.json so that Node's types stay out of src/, which must also run on
// Cloudflare Workers.

import { readFile } from 'node:fs/promises';
import process from 'node:process';

import { serve } from '@hono/node-server';

import {
  botsInRuleFile,
  createHub,
  parseDoorbells,
  generateKey,
  newEnrollLink,
  keepNames,
  parseRuleFile,
  PRODUCT_NAME,
  registerBot,
  withName,
} from '../src/hub';
import { MemoryStore } from '../src/store';

const rulesPath = process.env['HUB_RULES'] ?? 'node/rules.example.yaml';
const port = Number(process.env['PORT'] ?? '8787');

// The rule file is YAML. A .json file is read by the same loader, because
// JSON is YAML. A file with a problem stops the start: no rules, no hub.
const rulesText = await readFile(rulesPath, 'utf8');
const loaded = parseRuleFile(rulesText);
if (!loaded.ok) {
  console.error(`${PRODUCT_NAME}: ${rulesPath} is not a rule file that can be used.`);
  console.error(loaded.problem.message);
  process.exit(1);
}
const rules = loaded.rules;
const store = new MemoryStore();
await keepNames(store, rules);

console.log(`${PRODUCT_NAME}: rules from ${rulesPath}`);
console.log('Keys for this run. They are not stored, and they change on every start:');
for (const bot of botsInRuleFile(rules)) {
  console.log(`  ${bot.id.padEnd(32)} ${await registerBot(store, bot)}`);
}

const address = `http://127.0.0.1:${String(port)}`;

const app = createHub({
  store,
  loadRules: () => rules,
  readRulesText: () => rulesText,
  // 32 random bytes, for this run only.
  approvalSecret: generateKey(),
  // JSON, as in .dev.vars.example. Unset: no doorbells.
  doorbells: parseDoorbells(process.env['HUB_DOORBELLS']),
  onHeld: (held) => {
    console.log(`Held for you: a ${held.kind} from ${held.from} to ${held.to}, on ${held.topic}.`);
    console.log(`  Open to allow: ${address}${held.allow_path}`);
    console.log(`  Open to deny:  ${address}${held.deny_path}`);
    console.log(`  The links work until ${held.links_expire_at}.`);
    if (held.from_name !== undefined || held.to_name !== undefined) {
      console.log(`  You call them: ${withName(held.from, held.from_name)}, ${withName(held.to, held.to_name)}.`);
    }
  },
});

// A passkey is made for a name, not an address, so this link says localhost.
const enroll = await newEnrollLink(store, new Date());

serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
  console.log(`MCP endpoint: http://127.0.0.1:${String(info.port)}/mcp`);
  console.log(`Add your passkey: http://localhost:${String(info.port)}${enroll.path}`);
  console.log(`  The link works once, until ${enroll.expires_at}.`);
});
