// `npm run setup` (node/setup.ts) walks steps 3 to 5 of the Cloudflare
// deploy through the hub's setup routes. These tests run its walk,
// node/setup-flow.ts, against the real routes from src/hub/setup.ts, with
// the answers a person would type. Above all: the setup token is never
// printed, and it goes only to the hub's own /setup routes.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSetup } from '../src/hub/setup';
import { MemoryStore } from '../src/store';
import { hubOrigin, runSetup } from '../node/setup-flow';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.resolve(root, file), 'utf8');

const TOKEN = 'setup-token-for-tests-0123456789abcdef0123456789';
const HUB = 'https://bobo.example.workers.dev';

/** A hub's setup routes, as on Workers, and every request made to them. */
function hub({ token = TOKEN, rules } = {}) {
  const store = new MemoryStore();
  let text = rules;
  const app = createSetup({
    store,
    token,
    readRules: () => text,
    writeRules: (written) => {
      text = written;
    },
    approvalSecret: 'approval-secret-for-tests-0123456789abcdef',
  });
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init });
    return app.request(url, init);
  };
  return { store, fetch, requests, rules: () => text };
}

/** A person at the terminal: the answers they type, in order, and what they see. */
function person(fetch, { answers = [], secret = TOKEN, files = {} } = {}) {
  const said = [];
  const asked = [];
  const secrets = [];
  const io = {
    fetch,
    ask: async (question) => {
      asked.push(question);
      return answers.shift() ?? '';
    },
    askSecret: async (question) => {
      secrets.push(question);
      return secret;
    },
    say: (line) => {
      said.push(line);
    },
    readText: async (file) => (file in files ? files[file] : read(file)),
  };
  return { io, said, asked, secrets };
}

const shown = (said) => said.join('\n');

describe('npm run setup', () => {
  it('sends the rule file, makes a key for each bot and a passkey link, and never shows the token', async () => {
    const h = hub();
    const p = person(h.fetch, { answers: [HUB, '', '', '', ''] });
    expect(await runSetup(p.io)).toBe(0);

    // The token was asked for once, unseen, and appears nowhere in what was shown or asked.
    expect(p.secrets).toHaveLength(1);
    expect(shown(p.said)).not.toContain(TOKEN);
    expect(p.asked.join('\n')).not.toContain(TOKEN);

    // The example rule file is in use, and both of its bots now have keys that the hub stored.
    expect(h.rules()).toBe(read('node/rules.example.yaml'));
    const keys = [...shown(p.said).matchAll(/^ {2}(calendar|finance) +(bobo_[0-9a-f]+)$/gm)];
    expect(keys.map((match) => match[1])).toEqual(['calendar', 'finance']);
    expect((await h.store.listBots()).map((bot) => bot.id).sort()).toEqual(['calendar', 'finance']);

    // The passkey link is on the hub's own address.
    expect(shown(p.said)).toMatch(new RegExp(`^ {2}${HUB}/owner/enroll/bobo_[0-9a-f]+$`, 'm'));
    expect(shown(p.said)).toContain(`claude mcp add --transport http bobo ${HUB}/mcp --header "Authorization: Bearer bobo_`);
    expect(shown(p.said)).toContain('npx wrangler secret delete SETUP_TOKEN');
    // As getting started's step 9: without Telegram, answering a held message needs the token.
    expect(shown(p.said)).toContain(
      'Without Telegram, held messages are listed only by the setup routes, so keep the token while you answer them.',
    );
    expect(read('site/docs/getting-started/index.html')).toContain(
      'Without Telegram, held messages are listed only by the setup routes, so keep the token while you answer them.',
    );

    // Every request went to the hub's /setup routes, carried the token, and refused redirects.
    expect(h.requests.length).toBeGreaterThan(0);
    for (const { url, init } of h.requests) {
      expect(url.startsWith(`${HUB}/setup/`), url).toBe(true);
      expect(init.redirect).toBe('error');
      expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(init.headers.origin).toBeUndefined();
    }
  });

  it('takes the token from the environment without asking, and the choices from the command line', async () => {
    const h = hub();
    const p = person(h.fetch);
    const code = await runSetup(p.io, {
      hub: `${HUB}/mcp`,
      token: TOKEN,
      rules: 'node/rules.example.yaml',
      keys: ['finance'],
      passkey: false,
    });
    expect(code).toBe(0);
    expect(p.secrets).toEqual([]);
    expect(p.asked).toEqual([]);
    expect(shown(p.said)).toMatch(/^ {2}finance +bobo_/m);
    expect(shown(p.said)).not.toMatch(/^ {2}calendar +bobo_/m);
    expect(shown(p.said)).not.toContain('/owner/enroll/');
    expect(shown(p.said)).not.toContain(TOKEN);
  });

  it('prints the lines for Claude Code and for Codex, with the two-agents file from getting started', async () => {
    const html = read('site/docs/getting-started/index.html');
    const twoAgents = html
      .match(/<code data-rule-file="two-agents">([\s\S]*?)<\/code>/)[1]
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&');
    const h = hub();
    const p = person(h.fetch, { files: { 'two-agents.yaml': twoAgents } });
    const code = await runSetup(p.io, { hub: HUB, token: TOKEN, rules: 'two-agents.yaml', keys: 'all', passkey: false });
    expect(code).toBe(0);
    const said = shown(p.said);
    const cc = said.match(/^ {2}claude-code +(bobo_[0-9a-f]+)$/m)[1];
    const cx = said.match(/^ {2}codex +(bobo_[0-9a-f]+)$/m)[1];
    // Claude Code gets the claude-code key, Codex the codex key, each on this hub's address.
    expect(said).toContain(`claude mcp add --transport http bobo ${HUB}/mcp --header "Authorization: Bearer ${cc}"`);
    expect(said).toContain(`  url = "${HUB}/mcp"`);
    expect(said).toContain('  bearer_token_env_var = "BOBO_KEY"');
    expect(said).toContain(`  BOBO_KEY=${cx} codex`);
    expect(said).toContain(`$env:BOBO_KEY = "${cx}"; codex`);
    expect(said).not.toContain(`Bearer ${cx}`);
    expect(said).not.toContain(TOKEN);
    // The same lines as the page's Codex snippet.
    expect(html).toContain('[mcp_servers.bobo]\nurl = "https://bobo.&lt;your-subdomain&gt;.workers.dev/mcp"\nbearer_token_env_var = "BOBO_KEY"');
    expect(html).toContain("It prints one key for <code>claude-code</code> and one for <code>codex</code>, and the lines that connect each");
  });
  it('keeps the rule file in use when asked to, and makes no new key for a bot that has one unless asked', async () => {
    const h = hub();
    await runSetup(person(h.fetch).io, { hub: HUB, token: TOKEN, rules: 'node/rules.example.yaml', keys: 'all', passkey: false });
    const before = h.rules();
    const p = person(h.fetch, { answers: ['', '', 'y', 'n'] });
    expect(await runSetup(p.io, { hub: HUB, token: TOKEN })).toBe(0);
    expect(h.rules()).toBe(before);
    expect(p.asked[0]).toContain('press Enter to keep the one in use');
    expect(p.asked[1]).toContain('calendar has a key. Make a new one?');
    expect(shown(p.said)).not.toMatch(/^ {2}calendar +bobo_/m);
    expect(shown(p.said)).toMatch(/^ {2}finance +bobo_/m);
  });

  it('sends nothing when the rule file has a problem, and shows where', async () => {
    const h = hub();
    const p = person(h.fetch, { answers: ['bad.yaml'], files: { 'bad.yaml': 'bots:\n  a: { reads_untrusted: maybe }\n' } });
    expect(await runSetup(p.io, { hub: HUB, token: TOKEN })).toBe(1);
    expect(h.requests.some(({ init }) => init.method === 'PUT')).toBe(false);
    expect(h.rules()).toBeUndefined();
    expect(shown(p.said)).toContain('bad.yaml is not a rule file the hub can use. Nothing was sent.');
  });

  it('says that setup is off when the hub has no setup token, and changes nothing', async () => {
    const h = hub({ token: '' });
    const p = person(h.fetch);
    expect(await runSetup(p.io, { hub: HUB, token: TOKEN })).toBe(1);
    expect(shown(p.said)).toContain('Setup is off on this hub');
    expect(h.requests.map(({ init }) => init.method)).toEqual(['GET']);
  });

  it('says that the hub refused a wrong token, and changes nothing', async () => {
    const h = hub();
    const wrong = 'not-the-token-0123456789abcdef0123456789';
    const p = person(h.fetch, { secret: wrong });
    expect(await runSetup(p.io, { hub: HUB })).toBe(1);
    expect(shown(p.said)).toContain('The hub refused this setup token.');
    expect(shown(p.said)).not.toContain(wrong);
    expect(h.requests.map(({ init }) => init.method)).toEqual(['GET']);
  });

  it('refuses a token too short to open setup, before sending anything', async () => {
    const h = hub();
    const p = person(h.fetch, { secret: 'short' });
    expect(await runSetup(p.io, { hub: HUB })).toBe(1);
    expect(h.requests).toEqual([]);
  });

  it('sends the token only over https, or plain http to this machine', async () => {
    expect(hubOrigin(`${HUB}`)).toBe(HUB);
    expect(hubOrigin(`${HUB}/`)).toBe(HUB);
    expect(hubOrigin(`${HUB}/mcp`)).toBe(HUB);
    expect(hubOrigin(' https://hub.example.com/mcp/ ')).toBe('https://hub.example.com');
    expect(hubOrigin('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(hubOrigin('http://localhost:8787/mcp')).toBe('http://localhost:8787');
    for (const refused of [
      'http://bobo.example.workers.dev',
      'http://192.168.1.5:8787',
      'ftp://hub.example.com',
      'https://user:pass@hub.example.com',
      'https://hub.example.com/other',
      'https://hub.example.com/?next=x',
      'hub.example.com',
      '',
    ]) {
      expect(hubOrigin(refused), refused).toBeUndefined();
    }
    const h = hub();
    const p = person(h.fetch);
    expect(await runSetup(p.io, { hub: 'http://bobo.example.workers.dev', token: TOKEN })).toBe(1);
    expect(h.requests).toEqual([]);
  });

  it('is what package.json runs, reads the token only from the environment or the hidden prompt, and writes no file', () => {
    expect(JSON.parse(read('package.json')).scripts.setup).toBe('tsx node/setup.ts');
    const entry = read('node/setup.ts');
    const flow = read('node/setup-flow.ts');
    expect(entry).toContain("token: process.env['BOBO_SETUP_TOKEN'],");
    expect(entry).toContain("process.env['BOBO_HUB']");
    for (const source of [entry, flow]) {
      expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|console\.log/);
    }
    // The flow uses only what it is handed: no Node built-ins, no network of its own.
    expect(flow).not.toMatch(/from 'node:|(?<![.\w])fetch\(/);
  });
});
