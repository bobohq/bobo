// A hub on the local Workers runtime, on this machine only, and what a bot
// says to it. No Cloudflare account and nothing deployed.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

const { fetch } = globalThis;

/** Stops a program and what it started. */
export function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
  else process.kill(-child.pid, 'SIGKILL');
}

/** Starts a program that `stop` can end, and keeps what it prints in `printed`. */
export function start(command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', ...options });
  child.printed = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (text) => {
      child.printed += text;
      child.emit('printed', text);
    });
  }
  return child;
}

/** Waits until `ready` gives something, and says `what` was missing if it never does. */
export async function until(what, ready, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    let found;
    let why = '';
    try {
      found = await ready();
    } catch (error) {
      why = `: ${error.message}`; // Not up yet.
    }
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited ${seconds} s for ${what}${why}`);
    await sleep(300);
  }
}

/** Runs the hub in `folder`, a copy of this repository with `npm ci` done. */
export async function startHub(folder, port, { setupToken, approvalSecret }, more = []) {
  const kept = mkdtempSync(path.join(tmpdir(), 'bobo-hub-'));
  const secrets = path.join(kept, 'secrets.env');
  writeFileSync(secrets, `SETUP_TOKEN=${setupToken}\nAPPROVAL_SECRET=${approvalSecret}\n`);
  const args = ['dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', kept, '--env-file', secrets, '--show-interactive-dev-session=false', ...more];
  const hub = start(process.execPath, [path.join(folder, 'node_modules/wrangler/bin/wrangler.js'), ...args], {
    cwd: folder,
    env: { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: 'false' },
  });
  // Wrangler says it is ready before the hub answers.
  await until('the hub to start', () => /Ready on/.test(hub.printed), 120).catch((error) => {
    throw new Error(`${error.message}\n${hub.printed}`);
  });
  return hub;
}

/** One tool call by a bot, with its key. Gives what the tool answered. */
export async function call(address, key, name, args = {}) {
  const response = await fetch(`${address}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await response.text();
  const line = text.split('\n').find((each) => each.startsWith('data:'));
  const { result, error } = JSON.parse(line?.slice(5) ?? text);
  if (error !== undefined || result.isError) throw new Error(`${name}: ${text}`);
  return result.structuredContent ?? JSON.parse(result.content[0].text);
}
