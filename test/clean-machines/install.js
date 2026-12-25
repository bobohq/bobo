// Does what the getting-started page tells a stranger to do, on a machine
// that has never seen bobo: gets the code, installs it, gives the hub its
// secrets, sets it up from the terminal, and lets two bots talk.
//
//   node test/clean-machines/install.js [folder]
//
// The commands and the output they should give come from the page. Where the
// page needs a Cloudflare account: `wrangler login` is left out, the deploy is
// a dry run, and wrangler hands the secrets to a stand-in for Cloudflare's API
// on this machine, which gives them to a hub on the local Workers runtime.
//
// A step that does not work ends the run. Something the page says that is not
// quite what happened is a note: it is printed as a warning, and the run goes on.
// A block of commands that is neither typed nor listed in NOT_TYPED fails it too.

import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { call, failed, prints, start, startHub, stop, until } from './hub.js';
import { block, notSeen, notTaken, page, root } from './page.js';
import { Terminal, windows } from './terminal.js';

const port = Number(process.env['PORT'] ?? '8787');
const address = `http://127.0.0.1:${String(port)}`;
const kind = windows ? 'powershell' : 'sh';
const home = process.argv[2] ?? mkdtempSync(path.join(tmpdir(), 'stranger-'));
mkdirSync(home, { recursive: true });
const folder = path.join(home, 'bobo');

/** Blocks that need an account, a Telegram bot or another program. CONTRIBUTING.md says so too. */
const NOT_TYPED = ['secret put TELEGRAM_BOT_TOKEN', '/setup/telegram/start"', 'wrangler delete', 'claude mcp add', 'cline mcp add', 'openclaw mcp set'];

const lines = [];
const tell = (line) => {
  lines.push(line);
  process.stdout.write(`\n== ${line}\n`);
};
const note = (line) => {
  lines.push(`Note: ${line}`);
  process.stdout.write(`\n::warning title=getting started::${line}\n`);
};
/** The reader's own address in place of the page's example, and their own key or bot. */
const filled = (text, more = {}) => {
  let own = text.replaceAll('https://bobo.<your-subdomain>.workers.dev', address).replaceAll('http://127.0.0.1:8787', address);
  for (const [from, to] of Object.entries(more)) own = own.replaceAll(from, to);
  return own;
};
const json = (result) => JSON.parse(result.printed.slice(result.printed.indexOf('{'), result.printed.lastIndexOf('}') + 1));

// Cloudflare's API as far as `wrangler secret` needs it.
const secrets = {};
const api = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    const { pathname } = new globalThis.URL(request.url, address);
    if (request.method === 'PUT' && pathname.endsWith('/bobo/secrets')) {
      const { name, text } = JSON.parse(body);
      secrets[name] = text;
    } else if (request.method === 'DELETE' && pathname.includes('/bobo/secrets/')) {
      delete secrets[path.posix.basename(pathname)];
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ success: true, errors: [], messages: [], result: {} }));
  });
});
await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));

// A person's terminal, not a build's: npm and wrangler look at CI.
const env = {
  ...process.env,
  CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${String(api.address().port)}`,
  CLOUDFLARE_API_TOKEN: 'not-a-token',
  CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32),
};
delete env.CI;
delete env.GITHUB_ACTIONS;
// The page's `git clone` gets the version being checked, also from a branch.
if (process.env['GITHUB_REF'] !== 'refs/heads/main') {
  Object.assign(env, {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(root).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/bobohq/bobo',
  });
}

const policy = process.env['POWERSHELL_POLICY'] || 'Restricted';
const terminal = new Terminal(home, env, policy);
const running = [];
let refused = false;
/** Where PowerShell refuses npm.ps1, a command the way the page says to type it then. */
const allowed = (text) => (refused ? text.replace(/\b(npm|npx) /g, '$1.cmd ') : text);
/** Types a block. */
const type = async (text, seconds) => {
  const result = await terminal.run(allowed(text), seconds);
  assert.equal(result.code, 0, `it failed: ${text}`);
  return result;
};
const must = (shown, result) => assert.deepEqual(notSeen(shown, result.printed), [], 'the page shows output that did not appear');

try {
  tell(`${process.platform} ${process.arch}, Node ${process.version}${windows ? `, PowerShell with the policy ${policy}` : ''}`);

  // Get the code and install it once.
  const get = block('sh', 'git clone');
  let install;
  if (windows && policy === 'Restricted') {
    const first = await terminal.run(get);
    if (/running\s+scripts\s+is\s+disabled/.test(first.printed)) {
      refused = true;
      install = await type(get.split('\n').at(-1));
      const before = page.slice(0, page.indexOf('id="cloudflare-deploy"'));
      if (!before.includes('npm.cmd')) {
        note('A new Windows PC refuses npm ci in PowerShell: "running scripts is disabled". The page says to type npm.cmd only under Troubleshooting. The note after npm ci names npx.cmd alone.');
      }
    } else {
      assert.equal(first.code, 0, 'the install failed');
      install = first;
    }
  } else {
    install = await type(get, 600);
  }
  const done = block('output', 'added 241 packages').split('\n');
  must(done[0], install);
  for (const line of notSeen(done.slice(1).join('\n'), install.printed)) note(`After npm ci the page shows "${line}". That line did not appear.`);
  tell(`npm ci took ${install.seconds} s${refused ? '' : ' with the clone'}`);
  const warned = install.printed.split('\n').filter((line) => /npm warn/i.test(line));
  tell(`npm printed ${warned.length} warning lines${warned.length === 0 ? '' : `, the first: ${warned[0].trim()}`}`);

  // Step 1, as far as it goes without an account.
  const deploy = block('sh', 'npx wrangler login').split('\n').find((line) => line.includes('deploy'));
  const dry = await type(`${deploy} --dry-run`);
  assert.match(dry.printed, /--dry-run: exiting now/);
  tell('wrangler deploy --dry-run built the hub');

  // Step 2. The secrets go through the shell's pipe into the real wrangler.
  const put = await type(filled(block(kind, 'secret put SETUP_TOKEN')));
  assert.equal(put.printed.match(/Success!/g)?.length, 2, 'the page says that Success! comes twice');
  for (const name of ['SETUP_TOKEN', 'APPROVAL_SECRET']) {
    assert.match(put.printed, new RegExp(`Success! Uploaded secret ${name}`));
    assert.match(secrets[name] ?? '', /^[0-9a-f]{64}$/, `${name} did not arrive as 32 random bytes in hex`);
  }
  assert.notEqual(secrets.SETUP_TOKEN, secrets.APPROVAL_SECRET);
  tell('wrangler secret put handed over both secrets whole');
  let kept = secrets.SETUP_TOKEN;
  if (windows) {
    const token = secrets.SETUP_TOKEN;
    const line = block(kind, 'secret put SETUP_TOKEN').split('\n').find((each) => each.includes('SETUP_TOKEN'));
    await type(`[Console]::InputEncoding = [Text.Encoding]::UTF8\n${line}\n[Console]::InputEncoding = [Text.Encoding]::GetEncoding(437)`);
    if (secrets.SETUP_TOKEN === `\uFEFF${token}`) {
      // The hub below starts with the mark, and must take $T all the same.
      kept = secrets.SETUP_TOKEN;
      tell('PowerShell put a byte order mark before the setup token. The hub runs with it from here on');
    } else {
      assert.equal(secrets.SETUP_TOKEN, token);
    }
    secrets.SETUP_TOKEN = token;
  }

  const hub = await startHub(folder, port, { setupToken: kept, approvalSecret: secrets.APPROVAL_SECRET });
  running.push(hub);

  // Step 3, from the terminal.
  const shown = await type(block(kind, windows ? '$T' : 'echo "$T"'));
  assert.equal(shown.printed.trim(), secrets.SETUP_TOKEN);
  const link = json(await type(block(kind, '/setup/owner-link')));
  assert.ok(link.url.startsWith(address), 'the passkey link is not on this hub');

  // Steps 4 and 5 at once, with Enter for every question, then with the page's own rule file.
  const asked = await type(block(kind, 'npm run setup -- --no-passkey'));
  assert.match(asked.printed, /Bots in it: calendar, finance/);
  writeFileSync(path.join(folder, 'two-agents.yaml'), block('yaml', 'second-opinion'));
  const setup = await type(block(kind, '--rules two-agents.yaml'));
  const keys = Object.fromEntries([...setup.printed.matchAll(/^ {2}(claude-code|codex) +(bobo_\S+)/gm)].map((match) => [match[1], match[2]]));
  assert.deepEqual(Object.keys(keys), ['claude-code', 'codex'], 'npm run setup did not print the two keys');
  tell('npm run setup sent the rule file and made two keys');

  // The same with one command each.
  writeFileSync(path.join(folder, 'my-rules.yaml'), block('yaml', 'second-opinion'));
  const sent = json(await type(block(kind, '/setup/rules')));
  assert.deepEqual(sent.bots.map((bot) => bot.id), ['claude-code', 'codex']);
  keys.codex = json(await type(filled(block(kind, '/key"'), { '<bot-id>': 'codex' }))).key;

  // Check a key, as the page does.
  await type(windows ? `$KEY = "${keys.codex}"` : `KEY=${keys.codex}`);
  const who = json(await type(filled(block(kind, '"whoami"')))).result.structuredContent;
  assert.deepEqual([who.id, who.facts], ['codex', { reads_untrusted: true, holds_sensitive: false, acts_outside: true }]);

  // Step 7: a message, its answer, and one on a topic no rule lists.
  const question = await call(address, keys['claude-code'], 'send', { to: 'codex', topic: 'second-opinion', text: 'Does it handle an empty list?' });
  assert.equal(question.status, 'delivered');
  const inbox = await call(address, keys.codex, 'inbox');
  assert.equal((await call(address, keys.codex, 'reply', { message_id: inbox.messages[0].id, text: 'No.' })).status, 'delivered');
  const answer = await call(address, keys['claude-code'], 'wait_for_reply', { message_id: question.message_id });
  assert.match(JSON.stringify(answer), /No\./);
  assert.equal((await call(address, keys['claude-code'], 'send', { to: 'codex', topic: 'deploy', text: 'Deploy it.' })).status, 'blocked');
  const log = json(await type(block(kind, '/setup/log')));
  assert.equal(log.check.ok, true);
  tell('two bots talked: one message and its answer delivered, one blocked, and the log holds together');

  // Step 8: nothing waits. Allowing a held message is for the phone checks.
  assert.deepEqual(json(await type(block(kind, '/setup/held'))), { waiting: 0, links: true, held: [] });

  // Step 9.
  await type(block('sh', 'secret delete SETUP_TOKEN'));
  assert.equal(secrets.SETUP_TOKEN, undefined, 'wrangler did not delete the secret');
  stop(running.pop());

  // Try it on your machine.
  await until('the port to be free', () => globalThis.fetch(address).then(() => false, () => true));
  const [again, serve] = block('sh', 'npm run dev').split('\n');
  assert.ok(get.endsWith(again), `the page installs with "${again}" here, and in another way at the top`);
  const [shell, ...args] = windows ? ['powershell.exe', '-NoProfile', '-ExecutionPolicy', policy, '-Command'] : ['sh', '-c'];
  const dev = start(shell, [...args, allowed(serve)], { cwd: folder, env: { ...env, PORT: String(port) } });
  running.push(dev);
  await prints(dev, 'MCP endpoint');
  must(filled(block('output', 'Keys for this run')), dev);
  const local = Object.fromEntries([...dev.printed.matchAll(/^ {2}(calendar|finance) +(bobo_\S+)/gm)].map((match) => [match[1], match[2]]));
  assert.equal((await call(address, local.calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'Is 40 fine?' })).status, 'delivered');
  assert.equal((await call(address, local.finance, 'inbox')).messages.length, 1);
  tell(`${serve} prints what the page shows, and its two bots talked`);

  const left = notTaken(kind).filter((text) => !NOT_TYPED.some((words) => text.includes(words)));
  assert.deepEqual(left, [], 'the page has commands that this check does not type');
} catch (error) {
  failed(error);
} finally {
  for (const child of running) stop(child);
  terminal.close();
  api.close();
  if (process.env['GITHUB_STEP_SUMMARY']) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${lines.map((line) => `- ${line}`).join('\n')}\n`);
}
