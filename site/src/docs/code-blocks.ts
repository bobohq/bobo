// Every command and file on a docs page gets two things a phone needs:
//
// - a Copy button, so a command is taken without selecting it by hand;
// - each line in a block of its own, so a line too long for the screen wraps with a hanging
//   indent (docs.css) and still reads as one line, instead of scrolling off the side. The
//   indent starts from the line's own leading spaces, so a wrapped line in a rule file never
//   lines up with the next level of the file.
//
// Both are added here, not written in the pages: the pages stay plain text, and a page read
// without its script loses only the button and the indent. What is copied is the text exactly
// as the page has it, newlines included.

import { all } from '../dom';
import { showToast } from '../sections';

export const startCodeBlocks = (): void => {
  for (const pre of all('.doc pre')) {
    const code = pre.querySelector('code');
    if (!(code instanceof HTMLElement)) continue;
    const text = code.textContent;

    code.replaceChildren(
      ...text.split('\n').map((line) => {
        const span = document.createElement('span');
        span.className = 'line';
        span.textContent = line;
        const lead = /^ */.exec(line)?.[0].length ?? 0;
        if (lead > 0) span.style.setProperty('--lead', String(lead));
        return span;
      }),
    );

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'copy';
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => {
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
      clipboard.writeText(text).then(() => {
        showToast('Copied.');
      }, refused);
    });
    pre.prepend(copy);
  }
};
