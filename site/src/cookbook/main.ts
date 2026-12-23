// The entry point of every cookbook page. Styles are imported here so the
// build writes them to a stylesheet file: the pages have no inline style or
// script.
//
// On a recipe page it starts the playground with that recipe's rule file, and
// gives the printed file the copy button every code block has. The list of
// recipes has neither.

import '@fontsource-variable/overpass/wght.css';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/page.css';
import '../styles/playground.css';
import '../styles/docs.css';
import '../styles/cookbook.css';
import '../styles/motion.css';

import { startCodeBlocks } from '../docs/code-blocks';
import { startOnThisPage } from '../docs/on-this-page';
import { startPlayground } from '../playground/map';
import { startPreviewButtons } from '../sections';
import { scenarioFor } from './load';

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

startPreviewButtons();
startCodeBlocks();
startOnThisPage();

const panel = document.querySelector('#demo');
if (panel instanceof HTMLElement) {
  const scenario = scenarioFor(panel.dataset['recipe']);
  if (scenario === undefined) throw new Error('this page names a recipe that is not listed');
  startPlayground(reduce, scenario, { autoplay: false });
}
