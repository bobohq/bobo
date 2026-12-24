// Walks the hub's pages in Chrome on an Android phone: a running emulator that
// adb can reach. It reads the page and taps the screen, as a finger does.
//
//   node test/clean-machines/phone.js [folder for the pictures]
//
// The phone reaches a hub on this machine as http://localhost:8787, because a
// passkey needs https or localhost.
//
// What it cannot do: add a passkey. Android keeps passkeys in a Google Account
// and an emulator here has none, so the phone's own window refuses, or offers
// only another device. Chrome on Android has no software passkey for tests
// either: its DevTools port does not know WebAuthn. The walk goes up to the
// phone's window and back, and no signed-in page is checked on the phone.
//
// Something a person would stumble over is a note: it is printed as a warning,
// and the walk goes on.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { Chrome } from './chrome.js';
import { call, failed, startHub, stop, until } from './hub.js';
import { block, root } from './page.js';

const address = 'http://localhost:8787';
const pictures = path.resolve(process.argv[2] ?? 'phone-pictures');
mkdirSync(pictures, { recursive: true });

const adb = (...args) => execFileSync('adb', args, { maxBuffer: 1 << 26, timeout: 60_000 });
const phone = (line) => adb('shell', line).toString().trim();
const tell = (line) => process.stdout.write(`== ${line}\n`);
const note = (line) => process.stdout.write(`::warning title=on the phone::${line}\n`);

const chrome = new Chrome(9333, {
  tap: (x, y) => phone(`input tap ${x} ${y}`),
  swipeUp: () => phone('input swipe 540 1700 540 1100 400'),
});

/** What the phone itself draws, Chrome's own questions included: each thing with words, and where it is. */
const screen = () =>
  [...adb('exec-out', 'uiautomator dump /sdcard/screen.xml >/dev/null 2>&1; cat /sdcard/screen.xml; rm /sdcard/screen.xml').toString().matchAll(/<node [^>]*>/g)].map(([node]) => {
    const of = (name) => new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? '';
    const [left, top, right, bottom] = (of('bounds').match(/\d+/g) ?? []).map(Number);
    return { words: of('text') || of('content-desc'), kind: of('class').split('.').at(-1), at: `${(left + right) >> 1} ${(top + bottom) >> 1}` };
  });
/** Waits for `ready`. If it never comes, keeps a picture and says what was on the screen. */
const wait = async (what, ready, seconds = 60) => {
  try {
    return await until(what, ready, seconds);
  } catch (error) {
    let shown;
    try {
      picture('not-found');
      shown = screen().map((each) => each.words).filter(Boolean).join(' | ');
    } catch (lost) {
      shown = lost.message;
    }
    throw new Error(`${error.message}. On the screen: ${shown}`, { cause: error });
  }
};
/** Whether the phone is open. If not, gives its PIN: just after a start, the lock screen can come late. */
const opened = () => {
  const state = phone('dumpsys trust; dumpsys window');
  if (!state.includes('deviceLocked=1') && /mCurrentFocus=Window(?!.*NotificationShade)/.test(state)) return true;
  phone('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; sleep 2; input text 1234; input keyevent KEYCODE_ENTER; sleep 1');
  return false;
};
const drawn = (what, is) => wait(what, () => screen().find(is));
const read = (words) =>
  wait(`"${words}"`, async () => {
    if (!opened()) return undefined;
    const found = (await chrome.page()).things.find((each) => each.words === words);
    if (found) return found;
    // Chrome's own questions, such as about notifications, come when they like.
    const no = screen().find((each) => each.kind === 'Button' && each.words === 'No thanks');
    if (no) phone(`input tap ${no.at}`);
    return undefined;
  });
const tap = (words) => wait(`the button "${words}"`, () => opened() && chrome.touch((each) => (each.kind === 'button' || each.kind === 'a') && each.words === words));
let count = 0;
const picture = (name) => writeFileSync(path.join(pictures, `${String((count += 1)).padStart(2, '0')}-${name}.png`), adb('exec-out', 'screencap', '-p'));
const open = (url) => phone(`am start -a android.intent.action.VIEW -d '${url}' com.android.chrome`);

const token = randomBytes(32).toString('hex');
const hub = await startHub(root, 8787, { setupToken: token, approvalSecret: randomBytes(32).toString('hex') });
const setup = async (method, route, body) => {
  const response = await globalThis.fetch(address + route, { method, headers: { authorization: `Bearer ${token}` }, body });
  assert.equal(response.status, 200, `${method} ${route}`);
  return response.json();
};

try {
  tell(`Android ${phone('getprop ro.build.version.release')}, Chrome ${/versionName=(\S+)/.exec(phone('dumpsys package com.android.chrome'))?.[1]}`);
  adb('reverse', 'tcp:8787', 'tcp:8787');
  adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote');
  // A screen lock, as a passkey needs.
  phone('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; sleep 2; locksettings set-pin 1234');
  await wait('the phone to open', opened);
  // Chrome past its first questions.
  phone('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS');
  phone('echo "chrome --disable-fre --no-first-run" > /data/local/tmp/chrome-command-line');
  phone('am set-debug-app --persistent com.android.chrome');

  // Step 3 of the page: the setup token, up to the passkey.
  open(`${address}/setup/start`);
  await read('Set up bobo');
  picture('set-up');
  await wait('the field for the token', () => opened() && chrome.touch((each) => each.id === 'token'));
  await wait('the keyboard', () => phone('dumpsys input_method').includes('mInputShown=true'), 20);
  phone(`input text ${token}`);
  await wait('the token to be in the field', async () => (await chrome.page()).things.find((each) => each.id === 'token')?.typed === token.length);
  picture('token');
  const typing = await chrome.page();
  if (typing.things.find((each) => each.words === 'Continue').bottom > typing.high) note('While the token is typed, the keyboard covers the button Continue, or part of it.');
  await tap('Continue');
  await read('Add your passkey');
  picture('add-your-passkey');
  await tap('Add a passkey');
  const refusal = await drawn('the answer to "Add a passkey"', (each) => /signed in to your Google Account|^Use a different phone or tablet$|^Create passkey on another device/.test(each.words));
  picture('passkey-answer');
  tell(`"Add a passkey" opens the phone's own window. It says: ${refusal.words}`);
  const out = screen().find((each) => each.kind === 'Button' && /^(Cancel|OK)$/.test(each.words));
  phone(out ? `input tap ${out.at}` : 'input keyevent KEYCODE_BACK');
  const after = await wait('what the page says then', async () => (await chrome.page()).things.find((each) => each.id === 'status' && each.words !== '' && each.words !== 'Waiting for your passkey.'));
  picture('passkey-again');
  tell(`the page then says: ${after.words}`);
  if (!after.words.includes('Try again')) note(`After a refused passkey the page shows Chrome's own error, and not what to do: "${after.words}"`);

  // Signing in, up to the same limit.
  open(`${address}/owner`);
  await read('Sign in to bobo');
  picture('sign-in');

  // Step 8: a message the rules hold, allowed on the phone.
  await setup('PUT', '/setup/rules', block('yaml', 'second-opinion').replace(/(claude-code:.*holds_sensitive: )false/, '$1true'));
  const asker = (await setup('POST', '/setup/bots/claude-code/key')).key;
  const answerer = (await setup('POST', '/setup/bots/codex/key')).key;
  const text = 'Is it safe to retry this request?';
  assert.equal((await call(address, asker, 'send', { to: 'codex', topic: 'second-opinion', text })).status, 'held');
  assert.equal((await call(address, answerer, 'inbox')).messages.length, 0, 'a held message arrived before anyone allowed it');
  open((await setup('GET', '/setup/held')).held[0].allow_url);
  await read('Allow or deny this message?');
  await read(text);
  picture('held');
  await tap('Allow');
  await read('Allowed');
  picture('allowed');
  const { messages } = await call(address, answerer, 'inbox');
  assert.deepEqual(messages.map((message) => message.text), [text]);
  tell('a held message was opened and allowed on the phone, and it arrived');
} catch (error) {
  failed(error);
} finally {
  chrome.close();
  stop(hub);
}
