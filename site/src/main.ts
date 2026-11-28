// The site's one entry point. Styles are imported here so the build writes
// them to a stylesheet file: the page has no inline style or script.

import '@fontsource-variable/overpass/wght.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/page.css';
import './styles/playground.css';
import './styles/sections.css';
import './styles/marks.css';
import './styles/motion.css';

import { startPlayground } from './playground/map';
import { startPairbox, startPreviewButtons, startScreens } from './sections';

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

startPreviewButtons();
startPlayground(reduce);
startPairbox();
startScreens(reduce);
