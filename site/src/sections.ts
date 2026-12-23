// The parts of the page below the playground that respond to a click: the
// "not live yet" toast and the Apart / Connected / Through switch.

import { PRODUCT_NAME } from '../../src/hub/brand';
import { all, one } from './dom';

let toastTimer: number | undefined;

/** Says a few words in the toast at the foot of the screen, for a moment. */
export const showToast = (words: string): void => {
  const toast = one('#toast');
  toast.textContent = words;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2600);
};

/** Buttons that lead nowhere yet say so, instead of pretending to work. */
export const startPreviewButtons = (): void => {
  for (const button of all('[data-preview]')) {
    button.addEventListener('click', () => {
      // The build writes what to say on the button itself (see launch.ts).
      showToast(button.dataset['preview'] || `Not live yet. ${PRODUCT_NAME} is not released.`);
    });
  }
};

type Mode = 'apart' | 'direct' | 'hub';

const VERDICTS: Record<Mode, string> = {
  apart: 'Neither bot has all three risk facts. Neither can leak on its own.',
  direct: 'Together they have all three risk facts. A stranger’s message can now reach your secrets.',
  hub: `${PRODUCT_NAME} sees the whole path and asks you first, unless your rule lets a yes or no through.`,
};

const isMode = (value: string | undefined): value is Mode =>
  value !== undefined && Object.hasOwn(VERDICTS, value);

/** "Safe alone. Risky together." */
export const startPairbox = (): void => {
  const pairbox = one('#pairbox');
  const verdict = one('#verdict');
  const buttons = all('.seg button', pairbox);
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const mode = button.dataset['mode'];
      if (!isMode(mode)) return;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      pairbox.setAttribute('data-mode', mode);
      verdict.textContent = VERDICTS[mode];
    });
  }
};
