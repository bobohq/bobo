// `npm run setup`: sets up a hub on Cloudflare from this machine, in place of
// the curl commands in steps 3 to 5 of getting started. It sends the rule
// file, makes a key for each bot and makes the link that adds the owner's
// passkey. The walk itself is in setup-flow.ts.
//
//   npm run setup
//   npm run setup -- --hub https://bobo.<you>.workers.dev --rules my-rules.yaml --keys all --passkey
//
// The setup token comes from BOBO_SETUP_TOKEN or from a prompt that does not
// show what is typed. It is never printed and never written to a file. The
// hub's address may come from BOBO_HUB.

import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

import { runSetup, type SetupChoices, type SetupIO } from './setup-flow';

const USAGE = 'Usage: npm run setup -- [--hub <address>] [--rules <file>] [--keys all|none|<bot>,<bot>] [--passkey | --no-passkey]';

const options = {
  hub: { type: 'string' },
  rules: { type: 'string' },
  keys: { type: 'string' },
  passkey: { type: 'boolean' },
  'no-passkey': { type: 'boolean' },
} as const;

let values: ReturnType<typeof parseArgs<{ options: typeof options }>>['values'];
try {
  ({ values } = parseArgs({ options }));
} catch (error) {
  process.stdout.write(`${error instanceof Error ? error.message : String(error)}
${USAGE}
`);
  process.exit(2);
}

/** Lines typed ahead, when the answers come from a pipe rather than a person. */
let piped: string[] | undefined;
const nextPiped = async (): Promise<string> => {
  if (piped === undefined) {
    let all = '';
    for await (const chunk of process.stdin) all += String(chunk);
    piped = all.split(/\r?\n/);
  }
  return piped.shift() ?? '';
};

const ask = async (question: string): Promise<string> => {
  if (!process.stdin.isTTY) {
    process.stdout.write(question + '\n');
    return nextPiped();
  }
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
};

/** Reads one line without showing it. A paste arrives in one piece and is taken whole. */
const askSecret = (question: string): Promise<string> => {
  if (!process.stdin.isTTY) {
    process.stdout.write(question + '\n');
    return nextPiped();
  }
  const input = process.stdin;
  process.stdout.write(question);
  return new Promise((resolve) => {
    let typed = '';
    const done = (): void => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
      resolve(typed);
    };
    const onData = (chunk: Buffer): void => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\r' || character === '\n') {
          done();
          return;
        }
        if (character === '\u0003') {
          input.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (character === '\u007f' || character === '\b') typed = typed.slice(0, -1);
        else if (character >= ' ') typed += character;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
};

const io: SetupIO = {
  fetch: (url, init) => fetch(url, init),
  ask,
  askSecret,
  say: (line) => {
    process.stdout.write(line + '\n');
  },
  readText: (path) => readFile(path, 'utf8'),
};

const keys: SetupChoices['keys'] =
  values.keys === undefined
    ? undefined
    : values.keys === 'all' || values.keys === 'none'
      ? values.keys
      : values.keys.split(',').map((id) => id.trim());

const choices: SetupChoices = {
  hub: values.hub ?? process.env['BOBO_HUB'],
  token: process.env['BOBO_SETUP_TOKEN'],
  rules: values.rules,
  keys,
  passkey: values.passkey === true ? true : values['no-passkey'] === true ? false : undefined,
};

process.exitCode = await runSetup(io, choices);
