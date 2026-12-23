// One box for the reader's hub address. Every command on the page then has it,
// ready to copy, in place of the example.
//
// The page marks where the box goes with <div class="your-hub" hidden></div>,
// and reads well without it: the box is made here, because it does nothing
// without its script. What is given is read by hub-address.ts, and only the
// address it finds is kept: in this tab, until the tab closes, so that a reload
// does not lose it. Nothing is sent, and the content policy lets nothing be. The
// box never takes a key or a token.

import { all } from '../dom';
import { type Edit, editsFor, type HubAddress, type NoAddress, otherWorker, readAddress } from './hub-address';
import { holdStill } from './shells';

const KEPT_AS = 'hub-address';

/** Storage may be off, and then the address is only on the page. */
const keep = (host: string | undefined): void => {
  try {
    if (host === undefined) window.sessionStorage.removeItem(KEPT_AS);
    else window.sessionStorage.setItem(KEPT_AS, host);
  } catch {
    // Nothing to do: the page works the same until it is reloaded.
  }
};
const kept = (): string => {
  try {
    return window.sessionStorage.getItem(KEPT_AS) ?? '';
  } catch {
    return '';
  }
};

/** Changes a line in place, and leaves the colours of the rest of it as they are. */
const change = (line: HTMLElement, { at, length, words }: Edit): void => {
  const range = document.createRange();
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let before = 0;
  let started = false;
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    const after = before + (node.textContent ?? '').length;
    if (!started && at <= after) {
      range.setStart(node, at - before);
      started = true;
    }
    if (started && at + length <= after) {
      range.setEnd(node, at + length - before);
      break;
    }
    before = after;
  }
  range.deleteContents();
  const filled = document.createElement('span');
  filled.className = 'filled';
  filled.textContent = words;
  range.insertNode(filled);
};

/** Every block a reader may copy, with its lines as the build wrote them. */
const blocks = (): { code: HTMLElement; written: Node[]; connects: boolean }[] =>
  all('.code:not([data-code="output"]) code').map((code) => ({
    code,
    written: [...code.childNodes].map((node) => node.cloneNode(true)),
    // The snippets for the reader's own agents say which agent they are for.
    connects: code.dataset['connect'] !== undefined,
  }));

const REFUSED: Readonly<Record<Exclude<NoAddress, 'empty'>, string>> = {
  secret: 'That looks like a key or a token, so it was cleared. This box is only for the address.',
  unclear: 'That is not a hub address. It looks like bobo.your-name.workers.dev.',
};

const build = (place: HTMLElement): void => {
  const code = blocks();
  let hub: HubAddress | undefined;

  const label = document.createElement('label');
  label.htmlFor = 'hub-address';
  label.textContent = 'Paste your hub’s address';
  const field = document.createElement('input');
  field.id = 'hub-address';
  field.type = 'text';
  field.inputMode = 'url';
  field.autocapitalize = 'none';
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.placeholder = 'bobo.your-name.workers.dev';
  const button = document.createElement('button');
  button.type = 'button';
  const row = document.createElement('div');
  row.append(field, button);
  const says = document.createElement('p');
  says.id = 'hub-address-says';
  says.setAttribute('role', 'status');
  field.setAttribute('aria-describedby', says.id);

  const showButton = (): void => {
    button.textContent = hub !== undefined && field.value === hub.host ? 'Clear' : 'Fill in';
  };

  const show = (next: HubAddress | undefined): void => {
    hub = next;
    for (const { code: block, written, connects } of code) {
      block.replaceChildren(...written.map((node) => node.cloneNode(true)));
      if (next === undefined) continue;
      for (const line of all('.line', block)) {
        // From the last to the first, so that no change moves the next one.
        for (const edit of editsFor(line.textContent, next, connects).reverse()) change(line, edit);
      }
    }
    field.value = next?.host ?? '';
    field.removeAttribute('aria-invalid');
    const name = next === undefined ? undefined : otherWorker(next);
    says.textContent =
      next === undefined
        ? 'Every command on this page then has it, ready to copy. It stays in this tab and is not sent anywhere.'
        : `Done: the commands on this page now have your address${name === undefined ? '' : `, and --name ${name} where wrangler needs it`}.`;
    place.dataset['filled'] = String(next !== undefined);
    keep(next?.host);
    showButton();
  };

  const take = (given: string): void => {
    const found = readAddress(given);
    if (found === 'empty') {
      holdStill(field, () => {
        show(undefined);
      });
    } else if (typeof found === 'string') {
      if (found === 'secret') field.value = '';
      field.setAttribute('aria-invalid', 'true');
      says.textContent = REFUSED[found];
      showButton();
    } else {
      holdStill(field, () => {
        show(found);
      });
    }
  };

  field.addEventListener('input', showButton);
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') take(field.value);
  });
  // Read before the field joins the lines of what wrangler printed into one.
  field.addEventListener('paste', (event) => {
    const pasted = event.clipboardData?.getData('text') ?? '';
    const found = readAddress(pasted);
    if (found === 'empty' || found === 'unclear') return;
    event.preventDefault();
    take(pasted);
  });
  button.addEventListener('click', () => {
    if (button.textContent === 'Clear') {
      take('');
      field.focus({ preventScroll: true });
    } else take(field.value);
  });

  place.append(label, row, says);
  const before = readAddress(kept());
  show(typeof before === 'string' ? undefined : before);
  place.hidden = false;
};

export const startFillIn = (): void => {
  all('.your-hub').forEach(build);
};
