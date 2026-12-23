// The same command for two shells, as tabs.
//
// The page has both blocks, each with the name of its shell, and reads well
// that way. Here each group gets one bar with a tab for each block. The choice
// is one for the whole page: pick a shell once and every group follows. It
// starts at PowerShell on Windows and at macOS and Linux anywhere else, and is
// not stored: the site keeps nothing about a visitor. A picture of one shell,
// marked with data-shell, is shown with the blocks of that shell.

import { all, one } from '../dom';
import { copyButton } from './code-blocks';

/** What the tabs say. Short, so that both and the copy button fit one line on a phone. */
const TAB_NAMES: Readonly<Record<string, string>> = { sh: 'macOS, Linux', powershell: 'PowerShell' };

interface Pane {
  shell: string;
  tab: HTMLButtonElement;
  block: HTMLElement;
}

/**
 * Does something that changes the height of the page, and keeps an element
 * where the reader sees it. The browser's own way of holding the page still is
 * off meanwhile: with both, the page would move twice.
 */
const holdStill = (element: Element, change: () => void): void => {
  const root = document.documentElement;
  root.style.setProperty('overflow-anchor', 'none');
  const before = element.getBoundingClientRect().top;
  change();
  window.scrollBy({ top: element.getBoundingClientRect().top - before, behavior: 'instant' });
  window.requestAnimationFrame(() => {
    root.style.removeProperty('overflow-anchor');
  });
};

export const startShells = (): void => {
  const groups: Pane[][] = [];

  const pick = (shell: string): void => {
    for (const { shell: each, tab, block } of groups.flat()) {
      const picked = each === shell;
      tab.setAttribute('aria-selected', String(picked));
      tab.tabIndex = picked ? 0 : -1;
      block.hidden = !picked;
    }
    for (const picture of all('.shot[data-shell]')) picture.hidden = picture.dataset['shell'] !== shell;
  };

  const build = (group: HTMLElement, at: number): void => {
    const list = document.createElement('div');
    list.className = 'tabs';
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Your shell');

    const panes = all('.code', group).map((block): Pane => {
      const shell = block.dataset['code'] ?? '';
      const bar = one('.code-bar', block);
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.id = `shell-${String(at)}-${shell}`;
      tab.setAttribute('role', 'tab');
      tab.textContent = TAB_NAMES[shell] ?? one('.code-name', bar).textContent;
      block.id = `${tab.id}-block`;
      block.setAttribute('role', 'tabpanel');
      block.setAttribute('aria-labelledby', tab.id);
      tab.setAttribute('aria-controls', block.id);
      bar.remove();
      list.append(tab);
      return { shell, tab, block };
    });

    panes.forEach(({ shell, tab }, index) => {
      tab.addEventListener('click', () => {
        holdStill(tab, () => {
          pick(shell);
        });
      });
      tab.addEventListener('keydown', (event) => {
        const to = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: panes.length - 1 }[event.key];
        const next = to === undefined ? undefined : panes.at(to % panes.length);
        if (next === undefined) return;
        event.preventDefault();
        next.tab.click();
        next.tab.focus({ preventScroll: true });
      });
    });

    const bar = document.createElement('div');
    bar.className = 'code-bar';
    bar.append(
      list,
      copyButton(() => one('.code:not([hidden]) code', group)),
    );
    group.prepend(bar);
    group.classList.add('tabbed');
    groups.push(panes);
  };

  const start = (): void => {
    all('.shells').forEach(build);
    pick(/Windows/.test(navigator.userAgent) ? 'powershell' : 'sh');
  };

  // A link into the page may have scrolled it already. The section it leads to stays in place.
  const target = window.location.hash.length > 1 ? document.getElementById(window.location.hash.slice(1)) : null;
  if (target === null) start();
  else holdStill(target, start);
};
