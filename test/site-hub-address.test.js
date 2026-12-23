// The box on Getting started that puts the reader's own hub address into every
// command: what it takes as an address, what it refuses, and what changes in a
// command. What is shown here is run in a terminal, so nothing but a host name
// may ever come out of it.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { editsFor, EXAMPLE_HOST, LOCAL_HOST, otherWorker, readAddress } from '../site/src/docs/hub-address';

const EXAMPLE_ADDRESS = `https://${EXAMPLE_HOST}`;
const LOCAL_ADDRESS = `http://${LOCAL_HOST}`;
const read = (file) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
const page = read('site/docs/getting-started/index.html').replaceAll('&lt;', '<').replaceAll('&gt;', '>');

const HUB = { host: 'bobo.blue-harbor.workers.dev', worker: 'bobo' };
const NAMED = { host: 'my-hub.blue-harbor.workers.dev', worker: 'my-hub' };

/** The line after its edits, made from the last to the first, as the page does it. */
const filled = (line, hub, connects = false) =>
  editsFor(line, hub, connects).reduceRight((text, { at, length, words }) => text.slice(0, at) + words + text.slice(at + length), line);

describe('what is taken as an address', () => {
  it.each([
    'https://bobo.blue-harbor.workers.dev',
    'bobo.blue-harbor.workers.dev',
    '  HTTPS://Bobo.Blue-Harbor.workers.dev/  ',
    'https://bobo.blue-harbor.workers.dev/setup/start',
    'https://bobo.blue-harbor.workers.dev/mcp?a=1#b',
    'blue-harbor.workers.dev',
    'https://blue-harbor.workers.dev',
    'blue-harbor',
  ])('%s', (given) => {
    expect(readAddress(given)).toEqual(HUB);
  });

  it('finds it in all that wrangler prints, past the other addresses there', () => {
    const printed = `√ Creating a workers.dev subdomain for your account at https://blue-harbor.workers.dev. Ok to proceed? ... yes
Visit https://dash.cloudflare.com/${'0123456789abcdef'.repeat(2)}/workers/subdomain to edit your workers.dev subdomain
Uploaded bobo (6.59 sec)
Deployed bobo triggers (1.75 sec)
  https://bobo.blue-harbor.workers.dev
Current Version ID: f18a8900-612a-4668-bd4f-76c6df3e92a8`;
    expect(readAddress(printed)).toEqual(HUB);
  });

  it('knows the Worker by its address, and does not guess it on a domain of the reader’s own', () => {
    expect(otherWorker(readAddress('https://my-hub.blue-harbor.workers.dev'))).toBe('my-hub');
    expect(otherWorker(HUB)).toBeUndefined();
    expect(readAddress('hub.example.com')).toEqual({ host: 'hub.example.com' });
    expect(otherWorker(readAddress('https://hub.example.com/owner'))).toBeUndefined();
  });

  it('is not fooled by an address that only starts like one', () => {
    expect(readAddress('bobo.blue-harbor.workers.dev.example.com')).toEqual({ host: 'bobo.blue-harbor.workers.dev.example.com' });
  });

  it('takes no key and no token', () => {
    for (const secret of ['ab12'.repeat(16), `bobo_${'ab12'.repeat(16)}`, `Bearer bobo_${'0f'.repeat(32)}`, 'A1b2C3d4'.repeat(8)]) {
      expect(readAddress(secret)).toBe('secret');
    }
  });

  it.each([
    'bobo',
    'localhost',
    'http://127.0.0.1:8787',
    'http://hub.example.com',
    'https://hub.example.com:8443',
    'https://me@hub.example.com',
    'https://dash.cloudflare.com/workers',
    'https://github.com/bobohq/bobo',
    'https://bobo.fyi/docs/',
    'hello there',
    EXAMPLE_ADDRESS,
    'https://a.b.c.workers.dev',
  ])('not %s', (given) => {
    expect(readAddress(given)).toBe('unclear');
  });

  it('lets nothing through that a shell would act on', () => {
    for (const nasty of ['"; rm -rf ~; "', '$(id)', '`id`', '| sh', '&& id', "' x", '\\', '\n id', '<b>', '%0a']) {
      for (const given of [`https://${HUB.host}${nasty}`, `${nasty}https://${HUB.host}`, `https://bobo.blue${nasty}harbor.workers.dev`, `hub.example.com${nasty}`, `blue-harbor${nasty}`]) {
        const found = readAddress(given);
        if (typeof found !== 'string') expect(found.host).toMatch(/^[a-z0-9.-]+$/);
      }
    }
  });
});

describe('what changes in a command', () => {
  it('puts the address in place of the example', () => {
    expect(filled(`HUB=${EXAMPLE_ADDRESS}\n`, HUB)).toBe('HUB=https://bobo.blue-harbor.workers.dev\n');
    expect(filled(`$HUB = "${EXAMPLE_ADDRESS}"\n`, HUB)).toBe('$HUB = "https://bobo.blue-harbor.workers.dev"\n');
    expect(filled(`${EXAMPLE_ADDRESS}/setup/start`, HUB)).toBe('https://bobo.blue-harbor.workers.dev/setup/start');
  });

  it('puts it in place of this machine only where a snippet connects an agent', () => {
    expect(filled(`url = "${LOCAL_ADDRESS}/mcp"`, HUB, true)).toBe('url = "https://bobo.blue-harbor.workers.dev/mcp"');
    expect(filled(`curl ${LOCAL_ADDRESS}/mcp`, HUB)).toBe(`curl ${LOCAL_ADDRESS}/mcp`);
  });

  it('says the name of a Worker that is not bobo, in every wrangler command that needs it and in no other', () => {
    const lines = [...page.matchAll(/<pre[^>]*data-code="(?:sh|powershell)"[^>]*><code[^>]*>([\s\S]*?)<\/code>/g)]
      .flatMap(([, code]) => code.split('\n'))
      .filter((line) => line.includes('npx wrangler'));
    expect(lines.length).toBeGreaterThan(7);
    for (const line of lines) {
      expect(filled(line, HUB)).toBe(line);
      expect(filled(line, NAMED), line).toBe(line.endsWith('wrangler login') ? line : `${line} --name my-hub`);
    }
  });

  it('leaves no example address on Getting started written in a way it would miss', () => {
    const blocks = [...page.matchAll(/<pre[^>]*data-code="(?!output)[a-z]+"[^>]*><code[^>]*>([\s\S]*?)<\/code>/g)].map(([, code]) => code);
    const withExample = blocks.filter((code) => code.includes('your-subdomain'));
    expect(withExample.length).toBeGreaterThan(3);
    for (const code of withExample) {
      expect(code.split('\n').map((line) => filled(line, HUB)).join('\n')).not.toContain('your-subdomain');
    }
  });
});

describe('the box', () => {
  it('has one place on Getting started, before the first command that needs the address, and is hidden without script', () => {
    expect(page.split('<div class="your-hub" hidden></div>')).toHaveLength(2);
    expect(page.indexOf('class="your-hub"')).toBeLessThan(page.indexOf(`HUB=${EXAMPLE_ADDRESS}`));
  });

  it('sends nothing, and keeps only the address it read, for as long as the tab is open', () => {
    const script = read('site/src/docs/fill-in.ts');
    expect(script).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|cookie|innerHTML|location/);
    expect(script).toContain('keep(next?.host)');
    expect(script.match(/setItem\(/g)).toHaveLength(1);
  });
});
