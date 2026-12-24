// The page that Chrome on the phone shows: read through Chrome's DevTools
// port, tapped with a finger on the screen. The phone's own screen reader
// (uiautomator) now and then finds no page at all in Chrome on Android 15 and
// 16, so the walk uses it only for what the phone itself draws.

import { setTimeout as sleep } from 'node:timers/promises';

const { fetch, WebSocket } = globalThis;

/** What a reader can see of the page, once it is drawn: each thing with words, and where it is. */
const SEEN = `document.visibilityState !== 'visible' || performance.getEntriesByName('first-contentful-paint').length === 0 ? null : {
  high: visualViewport.height,
  ratio: devicePixelRatio,
  touched: window.boboTouched,
  things: [...document.body.querySelectorAll('*')].filter((each) => each.checkVisibility()).map((each) => {
    const { left, right, top, bottom } = each.getBoundingClientRect();
    return { kind: each.localName, id: each.id, words: (each.innerText ?? '').trim(), typed: each.value?.length ?? 0, x: (left + right) / 2, y: (top + bottom) / 2, top, bottom };
  }),
}`;

/** A connection to one tab. */
async function connect({ webSocketDebuggerUrl }) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  const waiting = new Map();
  let last = 0;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(new Error('Chrome did not take the connection')));
  });
  socket.addEventListener('message', ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    waiting.get(id)?.({ result, error });
    waiting.delete(id);
  });
  const send = async (method, params = {}) => {
    const id = (last += 1);
    const answered = new Promise((resolve) => waiting.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    const { result, error } = await Promise.race([answered, sleep(10_000, { error: { message: 'no answer' } }, { ref: false })]);
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  };
  return { send, close: () => socket.close() };
}

export class Chrome {
  tabs = new Map();

  /** `port` is Chrome's DevTools port, forwarded to this machine. `tap` and `swipeUp` move the finger. */
  constructor(port, { tap, swipeUp }) {
    Object.assign(this, { port, tap, swipeUp });
  }

  /** The tab in front, and what it shows. */
  async page() {
    const tabs = await (await fetch(`http://127.0.0.1:${this.port}/json`)).json();
    for (const each of tabs.filter(({ type }) => type === 'page')) {
      if (!this.tabs.has(each.id)) this.tabs.set(each.id, await connect(each));
      const { send } = this.tabs.get(each.id);
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: SEEN, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      if (result.value) return { ...result.value, send };
    }
    throw new Error('no tab is in front');
  }

  /** Puts a finger on the thing that `is` finds, after scrolling to it. False if the page is not ready for it. */
  async touch(is) {
    const { things, send } = await this.page();
    if (!things.some(is)) return false;
    // Touch the empty edge of the page first. That closes the keyboard, and
    // tells where the page begins on the screen.
    const [x, y] = [10, 1200];
    await send('Runtime.evaluate', {
      expression: 'window.boboTouched = null; addEventListener("pointerdown", (event) => (window.boboTouched = { x: event.clientX, y: event.clientY }), { once: true, capture: true })',
    });
    this.tap(x, y);
    await sleep(1000);
    const { touched, high, ratio, things: now } = await this.page();
    const thing = now.find(is);
    if (!touched || !thing) return false;
    if (thing.bottom > high) {
      this.swipeUp();
      await sleep(1000);
      return false;
    }
    this.tap(Math.round(x + (thing.x - touched.x) * ratio), Math.round(y + (thing.y - touched.y) * ratio));
    return true;
  }

  close() {
    for (const { close } of this.tabs.values()) close();
  }
}
