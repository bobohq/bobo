// What `npm run setup` does, without touching the terminal or the network
// itself: node/setup.ts hands it a way to ask, to print and to fetch. That
// keeps it testable against the real setup routes (test/node-setup.test.js).
//
// It walks the owner through steps 3 to 5 of the deploy: send the rule file,
// make a key for each bot, and make the link that adds the owner's passkey.
// It uses the hub's setup routes and nothing else, so it can do nothing a
// curl command could not.
//
// The setup token is never printed, never written anywhere and never sent
// anywhere but the hub's own /setup routes, over https (or plain http to
// this machine, for `npm run dev:worker`). A redirect is refused, so the
// token cannot be carried to another address.

import { parseRuleFile } from '../src/hub/rules';

export interface SetupIO {
  /** Sends a request. node/setup.ts passes the global fetch. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Asks a question and returns the answer, as typed. */
  ask: (question: string) => Promise<string>;
  /** Asks for a secret: what is typed is not shown. */
  askSecret: (question: string) => Promise<string>;
  /** Prints one line. */
  say: (line: string) => void;
  /** Reads a text file. */
  readText: (path: string) => Promise<string>;
}

export interface SetupChoices {
  /** The hub's address. Asked for if absent. */
  hub?: string | undefined;
  /** The setup token, from the environment. Asked for, unseen, if absent. */
  token?: string | undefined;
  /** The rule file to send. Asked for if absent. */
  rules?: string | undefined;
  /** Which bots get a new key: `all`, `none`, or a list. Asked for each bot if absent. */
  keys?: 'all' | 'none' | readonly string[] | undefined;
  /** Whether to make a passkey link. Asked for if absent. */
  passkey?: boolean | undefined;
}

/** The example rule file, offered when the hub has none yet. */
export const EXAMPLE_RULES = 'node/rules.example.yaml';

/** As src/hub/setup.ts: a shorter token never opens setup. */
const MIN_TOKEN_LENGTH = 32;

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The hub's origin, from what the owner typed: with or without a trailing
 * `/` or `/mcp`. Only https, except to this machine. `undefined` if it is not
 * an address the token may be sent to.
 */
export function hubOrigin(typed: string): string | undefined {
  let url: URL;
  try {
    url = new URL(typed.trim());
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return undefined;
  }
  if (!['/', '/mcp', '/mcp/'].includes(url.pathname)) return undefined;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return undefined;
}

const yes = (answer: string, byDefault: boolean): boolean => {
  const word = answer.trim().toLowerCase();
  if (word === '') return byDefault;
  return word === 'y' || word === 'yes';
};

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** Runs the walk. Returns the process's exit code: 0 when everything asked for was done. */
export async function runSetup(io: SetupIO, choices: SetupChoices = {}): Promise<number> {
  const { say } = io;

  const typedHub = choices.hub ?? (await io.ask("Your hub's address, such as https://bobo.<your-subdomain>.workers.dev: "));
  const hub = hubOrigin(typedHub);
  if (hub === undefined) {
    say('That is not an address to send a setup token to. Give the https address wrangler printed when it deployed the hub.');
    say('Plain http is only for a hub on this machine.');
    return 1;
  }

  const token = (choices.token ?? (await io.askSecret('Setup token (it is not shown as you type or paste it): '))).trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    say(`A setup token has ${String(MIN_TOKEN_LENGTH)} characters or more, and this one has fewer. Make one as step 2 of getting started shows.`);
    return 1;
  }

  const call = async (method: string, path: string, body?: string): Promise<Answer> => {
    const response = await io.fetch(hub + path, {
      method,
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      ...(body === undefined ? {} : { body }),
    });
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = {};
    }
    const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    return { status: response.status, body: record };
  };

  // Can we get in at all? The log is there on every hub with setup on.
  let probe: Answer;
  try {
    probe = await call('GET', '/setup/log');
  } catch {
    say(`Could not reach ${hub}. Check the address, and that the hub is deployed.`);
    return 1;
  }
  if (probe.status === 404) {
    say('Setup is off on this hub: it has no setup token. Set one with wrangler, as step 2 of getting started shows, and run this again.');
    return 1;
  }
  if (probe.status === 401) {
    say('The hub refused this setup token. Use the one you set with wrangler, or set a new one.');
    return 1;
  }
  if (probe.status !== 200) {
    say(`The hub answered ${String(probe.status)}. Nothing was changed.`);
    return 1;
  }
  say(`Signed in to setup on ${hub}.`);

  // The rule file.
  const current = await io.fetch(`${hub}/setup/rules`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    redirect: 'error',
  });
  const hasRules = current.status === 200;
  let rulesPath = choices.rules;
  if (rulesPath === undefined) {
    rulesPath = (
      await io.ask(
        hasRules
          ? 'Rule file to send (press Enter to keep the one in use): '
          : `Rule file to send (press Enter for ${EXAMPLE_RULES}): `,
      )
    ).trim();
    if (rulesPath === '' && !hasRules) rulesPath = EXAMPLE_RULES;
  }

  let bots: { id: string; has_key: boolean }[];
  if (rulesPath === '') {
    const kept = await call('PUT', '/setup/rules', await current.text());
    if (kept.status !== 200) {
      say('The rule file in use could not be read back. Send a rule file.');
      return 1;
    }
    bots = listedBots(kept.body);
    say('Kept the rule file in use.');
  } else {
    let text: string;
    try {
      text = await io.readText(rulesPath);
    } catch {
      say(`Could not read ${rulesPath}.`);
      return 1;
    }
    // Checked here first, so a mistake is shown before anything is sent.
    const parsed = parseRuleFile(text);
    if (!parsed.ok) {
      say(`${rulesPath} is not a rule file the hub can use. Nothing was sent.`);
      say(parsed.problem.message);
      return 1;
    }
    const sent = await call('PUT', '/setup/rules', text);
    if (sent.status !== 200) {
      say(`The hub refused ${rulesPath}, and kept the rules it had.`);
      const problem = sent.body['problem'];
      if (typeof problem === 'object' && problem !== null && 'message' in problem) {
        say(String(problem.message));
      }
      return 1;
    }
    bots = listedBots(sent.body);
    say(`Sent ${rulesPath}. It is in use from the next request.`);
  }
  say(`Bots in it: ${bots.map((bot) => bot.id).join(', ')}`);

  // Keys.
  const made: { id: string; key: string }[] = [];
  for (const bot of bots) {
    let wanted: boolean;
    if (choices.keys === 'all') wanted = true;
    else if (choices.keys === 'none') wanted = false;
    else if (choices.keys !== undefined) wanted = choices.keys.includes(bot.id);
    else if (bot.has_key) {
      wanted = yes(await io.ask(`${bot.id} has a key. Make a new one? The old one stops working. [y/N] `), false);
    } else {
      wanted = yes(await io.ask(`Make a key for ${bot.id}? A bot that signs in with OAuth needs none. [Y/n] `), true);
    }
    if (!wanted) continue;
    const answer = await call('POST', `/setup/bots/${encodeURIComponent(bot.id)}/key`);
    const key = answer.body['key'];
    if (answer.status !== 200 || typeof key !== 'string') {
      say(`No key was made for ${bot.id} (the hub answered ${String(answer.status)}).`);
      return 1;
    }
    made.push({ id: bot.id, key });
  }

  // The passkey link.
  const passkey = choices.passkey ?? yes(await io.ask('Make a link that adds your passkey? [Y/n] '), true);
  let link: { url: string; expires_at: string } | undefined;
  if (passkey) {
    const answer = await call('POST', '/setup/owner-link');
    const { url, expires_at: expiresAt } = answer.body;
    if (answer.status !== 200 || typeof url !== 'string' || typeof expiresAt !== 'string') {
      say(`No passkey link was made (the hub answered ${String(answer.status)}).`);
      return 1;
    }
    link = { url, expires_at: expiresAt };
  }

  say('');
  if (made.length > 0) {
    say('Keys. Each is shown this once: put it in its bot now.');
    const width = Math.max(...made.map((each) => each.id.length));
    for (const each of made) say(`  ${each.id.padEnd(width)}  ${each.key}`);
    say('');
    say(`Each bot connects to ${hub}/mcp with the header Authorization: Bearer <its key>.`);
    // Ready to paste: Claude Code for the bot named claude-code (or the first
    // bot), and Codex for a bot named codex, as getting started connects them.
    const forClaude = made.find((each) => each.id === 'claude-code') ?? made[0];
    if (forClaude !== undefined) {
      say(`In Claude Code, for ${forClaude.id}:`);
      say(`  claude mcp add --transport http bobo ${hub}/mcp --header "Authorization: Bearer ${forClaude.key}"`);
    }
    const forCodex = made.find((each) => each.id === 'codex');
    if (forCodex !== undefined) {
      say('In Codex, for codex: add these lines to ~/.codex/config.toml,');
      say('  [mcp_servers.bobo]');
      say(`  url = "${hub}/mcp"`);
      say('  bearer_token_env_var = "BOBO_KEY"');
      say('then start Codex with its key in BOBO_KEY:');
      say(`  BOBO_KEY=${forCodex.key} codex`);
      say(`  or in PowerShell: $env:BOBO_KEY = "${forCodex.key}"; codex`);
    }
    say('');
  }
  if (link !== undefined) {
    say('Add your passkey: open this link on your phone. It works once, until ' + link.expires_at + '.');
    say(`  ${link.url}`);
    say('');
  }
  say('When you are done, switch setup off: npx wrangler secret delete SETUP_TOKEN');
  say('Without Telegram, held messages are listed only by the setup routes, so keep the token while you answer them.');
  return 0;
}

function listedBots(body: Record<string, unknown>): { id: string; has_key: boolean }[] {
  const bots = body['bots'];
  if (!Array.isArray(bots)) return [];
  const listed: { id: string; has_key: boolean }[] = [];
  for (const bot of bots as unknown[]) {
    if (typeof bot !== 'object' || bot === null) continue;
    const { id, has_key: hasKey } = bot as Record<string, unknown>;
    if (typeof id === 'string') listed.push({ id, has_key: hasKey === true });
  }
  return listed;
}
