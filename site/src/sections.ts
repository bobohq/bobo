// The parts of the page below the playground that respond to a click: the
// "not live yet" toast, the Apart / Connected / Through switch, and the pager
// of the first-run screens.

import { PRODUCT_NAME } from '../../src/hub/brand';
import { all, one } from './dom';

/** Buttons that lead nowhere yet say so, instead of pretending to work. */
export const startPreviewButtons = (): void => {
  const toast = one('#toast');
  let timer: number | undefined;
  for (const button of all('[data-preview]')) {
    button.addEventListener('click', () => {
      // The build writes what to say on the button itself (see launch.ts).
      toast.textContent = button.dataset['preview'] || `Not live yet. ${PRODUCT_NAME} is not released.`;
      toast.hidden = false;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        toast.hidden = true;
      }, 2600);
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

/** The first-run screens scroll sideways, by the pager or the arrow keys. */
export const startScreens = (reduce: boolean): void => {
  const screens = one('#screens');
  const step = (direction: 1 | -1): void => {
    const first = screens.querySelector('.screen');
    const width = first === null ? 266 : first.getBoundingClientRect().width + 16;
    screens.scrollBy({ left: direction * width, behavior: reduce ? 'auto' : 'smooth' });
  };
  one('#prev').addEventListener('click', () => {
    step(-1);
  });
  one('#next').addEventListener('click', () => {
    step(1);
  });
  screens.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      step(1);
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      step(-1);
    }
  });
};
