// The entry point of every cookbook page. Styles are imported here so the
// build writes them to a stylesheet file: the pages have no inline style or
// script.
//
// On a recipe page it starts the playground with that recipe's rule file and
// wires the button that copies the file. The list of recipes has neither.

import '@fontsource-variable/overpass/wght.css';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/page.css';
import '../styles/playground.css';
import '../styles/docs.css';
import '../styles/cookbook.css';
import '../styles/motion.css';

import { startOnThisPage } from '../docs/on-this-page';
import { button, one } from '../dom';
import { startPlayground } from '../playground/map';
import { startPreviewButtons } from '../sections';
import { scenarioFor } from './load';

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

startPreviewButtons();
startOnThisPage();

const panel = document.querySelector('#demo');
if (panel instanceof HTMLElement) {
  const scenario = scenarioFor(panel.dataset['recipe']);
  if (scenario === undefined) throw new Error('this page names a recipe that is not listed');
  startPlayground(reduce, scenario, { autoplay: false });

  const copy = button('#copy');
  const copied = one('#copied');
  copy.addEventListener('click', () => {
    // What is copied is the text on the page: the recipe's rule file, as printed.
    const file = one('#ruleFile');
    // A browser may refuse the clipboard. The file is then selected, one key press from copied.
    const refused = (): void => {
      window.getSelection()?.selectAllChildren(file);
      copied.textContent = 'Could not copy. The file below is selected: copy it from there.';
    };
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined) {
      refused();
      return;
    }
    clipboard.writeText(file.textContent).then(() => {
      copied.textContent = 'Copied.';
    }, refused);
  });
}
