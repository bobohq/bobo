// Records site/public/teams-demo.gif, the demo on /docs/teams/, and its tall cut for
// phones, teams-demo-tall.gif, with a still picture of each.
//
//   BROWSER="path to Chrome or Edge" node site/card/record-teams-demo.mjs
//
// Nothing in it is scripted but the bots' words. It starts the real hub
// (node/serve.ts, as `npm run dev` does) with the inbox reader's rule file,
// connects three bots with the MCP SDK's own client, and opens the hub's own
// approval page in a headless browser, which presses Allow. Each receipt it
// shows is the one the hub gave. If the hub decides anything other than what
// the captions say, the script stops and writes nothing.
//
// The frames are drawn in teams-demo.html, which takes its colours and type
// from tokens.css, and written as a GIF by the small encoder at the end of
// this file, so recording needs no package beyond the repository's own.

import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const OUT = path.join(root, 'site', 'public');
const RULES = path.join(root, 'site', 'src', 'cookbook', 'recipes', 'inbox-reader.yaml');
const PORT = 8797;
const ADDRESS = `http://127.0.0.1:${String(PORT)}`;
/** The caption of the frame that is also the still picture. */
const BUTTONS = 'Below it: why it waits, and two buttons.';
const STAGES = [
  { file: 'teams-demo.gif', width: 880, height: 520, query: '' },
  { file: 'teams-demo-tall.gif', width: 400, height: 840, query: '?tall' },
];

const BROWSERS = [
  process.env['BROWSER'],
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

// ---------------------------------------------------------------------------
// The hub, as `npm run dev` runs it.

const startHub = async () => {
  const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsx, 'node/serve.ts'], {
    cwd: root,
    env: { ...process.env, HUB_RULES: path.relative(root, RULES).replaceAll('\\', '/'), PORT: String(PORT) },
  });
  const lines = [];
  let buffered = '';
  child.stdout.on('data', (chunk) => {
    buffered += String(chunk);
    const parts = buffered.split('\n');
    buffered = parts.pop() ?? '';
    lines.push(...parts.map((line) => line.replace(/\r$/, '')));
  });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  for (let tries = 0; !lines.some((line) => line.startsWith('MCP endpoint:')); tries += 1) {
    if (tries > 200) throw new Error('the hub did not start');
    await sleep(100);
  }
  const keys = {};
  for (const line of lines) {
    const match = /^ {2}([a-z][a-z0-9-]*) +(bobo_[0-9a-f]+)$/.exec(line);
    if (match) keys[match[1]] = match[2];
  }
  return { child, lines, keys };
};

/** What the hub printed, as it is shown: keys and links cut short, since they are secrets even for one run. */
const shown = (lines) =>
  lines
    .filter((line) => line.trim() !== '')
    .map((line) =>
      line
        .replace(/(bobo_)[0-9a-f]+/g, '$1••••••')
        .replace(/(\/(?:approvals|owner\/enroll)\/)\S+/g, '$1••••••')
        .replace(/ {3,}/g, '  '),
    );

// ---------------------------------------------------------------------------
// A bot: the MCP SDK's own client, with its key.

const connect = async (key) => {
  const client = new Client({ name: 'teams-demo-bot', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${ADDRESS}/mcp`), {
    fetch: (input, init) => {
      const headers = new globalThis.Headers(init?.headers);
      headers.set('authorization', `Bearer ${key}`);
      return globalThis.fetch(input, { ...init, headers });
    },
  });
  await client.connect(transport);
  return {
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError === true) throw new Error(`${name}: ${JSON.stringify(result.content)}`);
      return result.structuredContent;
    },
    close: () => client.close(),
  };
};

const expectThat = (what, actual, expected) => {
  if (actual !== expected) throw new Error(`${what}: the hub said ${String(actual)}, the demo says ${String(expected)}. Nothing was written.`);
};

// ---------------------------------------------------------------------------
// The browser, driven over the DevTools protocol.

const startBrowser = async (profile) => {
  const binary = BROWSERS.find((candidate) => candidate !== undefined && existsSync(candidate));
  if (binary === undefined) throw new Error('no browser: set BROWSER to the path of Chrome or Edge');
  // Private, and without the sign-in Edge does by itself on Windows: the profile must hold nothing of the person who records.
  const child = spawn(binary, ['--headless=new', '--inprivate', '--incognito', '--disable-features=msImplicitSignin', '--disable-sync', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank']);
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let tries = 0; !existsSync(portFile); tries += 1) {
    if (tries > 200) throw new Error('the browser did not start');
    await sleep(100);
  }
  const [port, address] = (await readFile(portFile, 'utf8')).split('\n');
  /** Asks it to close: Edge can start itself again under another process id, which a kill would miss. */
  const close = async () => {
    const socket = new globalThis.WebSocket(`ws://127.0.0.1:${port}${address}`);
    await Promise.race([
      new Promise((resolve) => {
        socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })), { once: true });
        for (const end of ['close', 'error']) socket.addEventListener(end, resolve, { once: true });
      }),
      sleep(5000),
    ]);
    child.kill();
  };
  return { port, close };
};

const openTab = async (port) => {
  const target = await (await globalThis.fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new globalThis.WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  let next = 0;
  const waiting = new Map();
  const loaded = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined && waiting.has(message.id)) {
      waiting.get(message.id)(message);
      waiting.delete(message.id);
    } else if (message.method === 'Page.loadEventFired') loaded.push(true);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      next += 1;
      waiting.set(next, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
      socket.send(JSON.stringify({ id: next, method, params }));
    });
  await send('Page.enable');
  const untilLoaded = async () => {
    for (let tries = 0; loaded.length === 0; tries += 1) {
      if (tries > 200) throw new Error('a page did not load');
      await sleep(50);
    }
    loaded.length = 0;
    await sleep(150);
  };
  return {
    send,
    async go(url) {
      loaded.length = 0;
      await send('Page.navigate', { url });
      await untilLoaded();
    },
    untilLoaded,
    evaluate: async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value,
    // In front first: a private window draws only the tab in front, and a picture of another never comes.
    shot: async () => {
      await send('Page.bringToFront');
      return Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    },
    close: () => socket.close(),
  };
};

// ---------------------------------------------------------------------------
// The recording.

const record = async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'bobo-teams-demo-'));
  const hub = await startHub();
  const browser = await startBrowser(path.join(work, 'profile'));
  const frames = STAGES.map(() => []);
  try {
    const stages = [];
    for (const { width, height, query } of STAGES) {
      const stage = await openTab(browser.port);
      await stage.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await stage.go(pathToFileURL(path.join(here, 'teams-demo.html')).href + query);
      await stage.evaluate('document.fonts.ready.then(() => true)');
      stages.push(stage);
    }
    // 360 by 522 is the stage's phone screen, 240 by 348, at one and a half times.
    const phone = await openTab(browser.port);
    await phone.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 522, deviceScaleFactor: 2, mobile: true });

    const events = [];
    let screen = null;
    const frame = async (caption, seconds) => {
      const state = JSON.stringify({ hub: shown(hub.lines), events, phone: screen, caption });
      for (const [n, stage] of stages.entries()) {
        await stage.evaluate(`window.render(${state})`);
        await sleep(60);
        frames[n].push({ png: await stage.shot(), delay: Math.round(seconds * 100), caption });
      }
    };
    const phoneShot = async () => `data:image/png;base64,${(await phone.shot()).toString('base64')}`;

    const bots = {};
    for (const name of ['inbox', 'assistant', 'money']) bots[name] = await connect(hub.keys[name]);
    await frame('A hub on a laptop, with the inbox reader’s rule file.', 3);

    // 1. The assistant asks the money bot. The rule allows it, and the answer may only be yes or no.
    const question = { from: 'assistant', to: 'money', topic: 'budget-check', text: 'Can we spend 200 on the trip?' };
    events.push({ ...question });
    await frame('The assistant asks the money bot a budget question.', 2);
    const asked = await bots.assistant.call('send', { to: question.to, topic: question.topic, text: question.text });
    expectThat('the question', asked.status, 'delivered');
    events.at(-1).status = asked.status;
    await frame('The rule allows it: delivered.', 2.5);

    const [delivered] = (await bots.money.call('inbox')).messages;
    expectThat('the money bot’s inbox', delivered?.text, question.text);
    events.push({ from: 'money', to: 'assistant', topic: 'budget-check', text: 'yes' });
    const answered = await bots.money.call('reply', { message_id: delivered.id, text: 'yes' });
    expectThat('the answer', answered.status, 'delivered');
    events.at(-1).status = answered.status;
    const back = await bots.assistant.call('wait_for_reply', { message_id: asked.message_id, seconds: 5 });
    expectThat('the reply the assistant waited for', back.reply?.text, 'yes');
    await frame('The money bot may only answer yes or no. Its yes comes back.', 3);

    // 2. The inbox bot, which reads mail anyone can send, sends the money bot an invoice.
    const invoice = { from: 'inbox', to: 'money', topic: 'invoice', text: 'Invoice from the plumber: 120, due Friday.' };
    events.push({ ...invoice });
    await frame('The inbox bot reads mail anyone can send. It passes on an invoice.', 2.5);
    const sent = await bots.inbox.call('send', { to: invoice.to, topic: invoice.topic, text: invoice.text });
    expectThat('the invoice', sent.status, 'held');
    expectThat('why the invoice waits', sent.reasons.includes('path_check'), true);
    events.at(-1).status = sent.status;
    await sleep(200);
    await frame('Together the two bots hold all three risk facts, so the hub holds it for you.', 3.5);

    // 3. The owner opens the link on a phone, reads the message and presses Allow.
    const allowLine = hub.lines.find((line) => line.trimStart().startsWith('Open to allow: '));
    if (allowLine === undefined) throw new Error('the hub printed no link');
    await phone.go(allowLine.trim().slice('Open to allow: '.length));
    screen = await phoneShot();
    await frame('You open the link on your phone and read what waits.', 4);
    await phone.evaluate("document.querySelector('form.deny').scrollIntoView({ block: 'end' }), true");
    await sleep(150);
    screen = await phoneShot();
    await frame(BUTTONS, 3);
    await phone.evaluate("document.querySelector('form.allow button').click(), true");
    await phone.untilLoaded();
    screen = await phoneShot();
    const heading = await phone.evaluate("document.querySelector('h1')?.textContent");
    expectThat('the page after Allow', heading, 'Allowed');
    events.at(-1).status = 'allowed';
    await frame('You press Allow.', 2.5);

    const inbox = (await bots.money.call('inbox')).messages;
    expectThat('the money bot’s inbox after Allow', inbox.at(-1)?.text, invoice.text);
    await frame('The invoice is in the money bot’s inbox. Your answer changed no rule.', 4.5);

    for (const bot of Object.values(bots)) await bot.close();
    for (const stage of stages) stage.close();
    phone.close();
  } finally {
    hub.child.kill();
    await browser.close();
    await sleep(500);
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
  return frames;
};

// ---------------------------------------------------------------------------
// PNG in, GIF out. The browser's screenshots are 8-bit RGB or RGBA PNGs.

const decodePng = (buffer) => {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0) throw new Error('an 8-bit, non-interlaced PNG is expected');
      channels = { 2: 3, 6: 4 }[body[9]];
      if (channels === undefined) throw new Error('an RGB or RGBA PNG is expected');
    } else if (type === 'IDAT') data.push(body);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const rows = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? rows[y * stride + x - channels] : 0;
      const up = y > 0 ? rows[(y - 1) * stride + x] : 0;
      const corner = x >= channels && y > 0 ? rows[(y - 1) * stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      }
      rows[y * stride + x] = value & 0xff;
    }
  }
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += channels) {
    rgb[i] = rows[j];
    rgb[i + 1] = rows[j + 1];
    rgb[i + 2] = rows[j + 2];
  }
  return { width, height, rgb };
};

/** One palette for every frame: the 256 most used colours, at 5 bits a channel. */
const paletteOf = (images) => {
  const count = new Uint32Array(32768);
  const sum = new Float64Array(32768 * 3);
  for (const { rgb } of images) {
    for (let i = 0; i < rgb.length; i += 3) {
      const bin = ((rgb[i] >> 3) << 10) | ((rgb[i + 1] >> 3) << 5) | (rgb[i + 2] >> 3);
      count[bin] += 1;
      sum[bin * 3] += rgb[i];
      sum[bin * 3 + 1] += rgb[i + 1];
      sum[bin * 3 + 2] += rgb[i + 2];
    }
  }
  const bins = [...count.keys()].filter((bin) => count[bin] > 0).sort((a, b) => count[b] - count[a]).slice(0, 256);
  const palette = bins.map((bin) => [0, 1, 2].map((c) => Math.round(sum[bin * 3 + c] / count[bin])));
  const nearest = new Int16Array(32768).fill(-1);
  const indexOf = (r, g, b) => {
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (nearest[bin] < 0) {
      let best = 0;
      let bestDistance = Infinity;
      palette.forEach(([pr, pg, pb], index) => {
        const distance = 3 * (pr - r) ** 2 + 4 * (pg - g) ** 2 + 2 * (pb - b) ** 2;
        if (distance < bestDistance) [best, bestDistance] = [index, distance];
      });
      nearest[bin] = best;
    }
    return nearest[bin];
  };
  return { palette, indexOf };
};

/** GIF's variable-length LZW, for 8-bit pixels, packed in sub-blocks. */
const lzw = (pixels) => {
  const CLEAR = 256;
  const END = 257;
  const out = [];
  let bits = 0;
  let bitCount = 0;
  let size = 9;
  let nextCode = 258;
  let table = new Map();
  const emit = (code) => {
    bits |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      out.push(bits & 0xff);
      bits >>>= 8;
      bitCount -= 8;
    }
  };
  emit(CLEAR);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i += 1) {
    const k = pixels[i];
    const key = (prefix << 8) | k;
    const found = table.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (nextCode < 4096) {
      table.set(key, nextCode);
      nextCode += 1;
      if (nextCode > 1 << size && size < 12) size += 1;
    } else {
      emit(CLEAR);
      table = new Map();
      nextCode = 258;
      size = 9;
    }
    prefix = k;
  }
  emit(prefix);
  emit(END);
  if (bitCount > 0) out.push(bits & 0xff);
  const blocks = [];
  for (let i = 0; i < out.length; i += 255) {
    const chunk = out.slice(i, i + 255);
    blocks.push(chunk.length, ...chunk);
  }
  return Buffer.from([8, ...blocks, 0]);
};

const encodeGif = (frames) => {
  const images = frames.map((each) => decodePng(each.png));
  const { width, height } = images[0];
  const { palette, indexOf } = paletteOf(images);
  const parts = [Buffer.from('GIF89a', 'latin1')];
  const screen = Buffer.alloc(7);
  screen.writeUInt16LE(width, 0);
  screen.writeUInt16LE(height, 2);
  screen[4] = 0xf7;
  parts.push(screen, Buffer.from(Array.from({ length: 256 }, (_, i) => palette[i] ?? [0, 0, 0]).flat()));
  parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'latin1'), 0x03, 0x01, 0x00, 0x00, 0x00]));
  let previous = null;
  const pending = [];
  images.forEach(({ rgb }, n) => {
    const indexed = new Uint8Array(width * height);
    for (let p = 0, i = 0; p < indexed.length; p += 1, i += 3) indexed[p] = indexOf(rgb[i], rgb[i + 1], rgb[i + 2]);
    // Only the rectangle that changed since the frame before is written.
    let [left, top, right, bottom] = [0, 0, width - 1, height - 1];
    if (previous !== null) {
      [left, top, right, bottom] = [width, height, -1, -1];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (indexed[y * width + x] !== previous[y * width + x]) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      }
      if (right < 0) {
        pending.at(-1).delay += frames[n].delay;
        return;
      }
    }
    const w = right - left + 1;
    const h = bottom - top + 1;
    const pixels = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) pixels.set(indexed.subarray((top + y) * width + left, (top + y) * width + left + w), y * w);
    pending.push({ left, top, w, h, pixels, delay: frames[n].delay });
    previous = indexed;
  });
  for (const each of pending) {
    const control = Buffer.from([0x21, 0xf9, 0x04, 0x04, 0, 0, 0, 0]);
    control.writeUInt16LE(each.delay, 4);
    const descriptor = Buffer.alloc(10);
    descriptor[0] = 0x2c;
    descriptor.writeUInt16LE(each.left, 1);
    descriptor.writeUInt16LE(each.top, 3);
    descriptor.writeUInt16LE(each.w, 5);
    descriptor.writeUInt16LE(each.h, 7);
    parts.push(control, descriptor, lzw(each.pixels));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
};

const recorded = await record();
for (const [n, { file }] of STAGES.entries()) {
  const gif = encodeGif(recorded[n]);
  await writeFile(path.join(OUT, file), gif);
  // The frame with both buttons, for whoever asked their device for less motion.
  const still = recorded[n].find((each) => each.caption === BUTTONS);
  if (still === undefined) throw new Error('the recording has no frame with the buttons');
  await writeFile(path.join(OUT, file.replace('.gif', '-still.png')), still.png);
  const seconds = recorded[n].reduce((total, each) => total + each.delay, 0) / 100;
  console.log(`site/public/${file}: ${String(recorded[n].length)} frames, ${String(seconds)} s, ${String(Math.round(gif.length / 1024))} KiB`);
}
