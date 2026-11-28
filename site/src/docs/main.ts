// The entry point of every docs page. Styles are imported here so the build
// writes them to a stylesheet file: the pages have no inline style or script.
// playground.css is here for the signalling panel, which one page uses to show
// the three decisions. The only behaviour is the "not live yet" toast behind
// the GitHub button.

import '@fontsource-variable/overpass/wght.css';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/page.css';
import '../styles/playground.css';
import '../styles/docs.css';
import '../styles/motion.css';

import { startPreviewButtons } from '../sections';

startPreviewButtons();
