// A copy button in the bar of every code block but output, which nobody pastes.
// A phone needs one: a command is taken without selecting it by hand.
//
// It is added here, not by the build, because it does nothing without its
// script. What is copied is the text exactly as the page has it, newlines
// included: the colours and the lines are only spans around it (highlight.ts).

import { all, one } from '../dom';
import { showToast } from '../sections';
import { EXAMPLE_HOST } from './hub-address';

const SVG = 'http://www.w3.org/2000/svg';

/** Two sheets, one behind the other. It stays the same after copying: the words change, not the sign. */
const copyIcon = (): SVGSVGElement => {
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M6.5 5.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1zM3.5 10.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1');
  icon.append(path);
  return icon;
};

/** A button that copies the code `current` finds when it is pressed. */
export const copyButton = (current: () => HTMLElement): HTMLButtonElement => {
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'copy';
  const words = document.createElement('span');
  words.textContent = 'Copy';
  copy.append(copyIcon(), words);

  let back: number | undefined;
  copy.addEventListener('click', () => {
    const code = current();
    // A browser may refuse the clipboard. The text is then selected, one key press from copied.
    const refused = (): void => {
      window.getSelection()?.selectAllChildren(code);
      showToast('Could not copy. The text is selected: copy it from there.');
    };
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined) {
      refused();
      return;
    }
    clipboard.writeText(code.textContent).then(() => {
      words.textContent = 'Copied';
      window.clearTimeout(back);
      back = window.setTimeout(() => {
        words.textContent = 'Copy';
      }, 2600);
      if (code.textContent.includes(EXAMPLE_HOST)) showToast('Copied. Put your own address in place of the example.');
      else showToast('Copied.');
    }, refused);
  });
  return copy;
};

/** Every block that stands alone. The blocks of a group of shells share one button (shells.ts). */
export const startCodeBlocks = (): void => {
  for (const block of all('.code:not([data-code="output"])')) {
    if (block.closest('.shells') !== null) continue;
    one('.code-bar', block).append(copyButton(() => one('code', block)));
  }
};
