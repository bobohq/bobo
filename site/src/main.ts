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

import { one, oneOf } from './dom';
import { startHeroParallax } from './hero-parallax';
import { DEMO } from './playground/demo';
import { startPlayground } from './playground/map';
import { startPairbox, startPreviewButtons } from './sections';

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

startPreviewButtons();
startHeroParallax();
const playground = startPlayground(reduce, DEMO, { autoplay: true });

// "Try a recipe": the same map, loaded with a cookbook recipe's rule file. The
// recipes, and the loader that reads their rule files, are fetched when first asked for.
const picker = oneOf(HTMLSelectElement, '#recipe');
const recipeLink = oneOf(HTMLAnchorElement, '#recipeLink');
const pick = async (): Promise<void> => {
  const slug = picker.value;
  if (slug === '') {
    playground.load(DEMO);
    recipeLink.textContent = 'All recipes';
    recipeLink.href = '/cookbook/';
    return;
  }
  const { scenarioFor } = await import('./cookbook/load');
  const scenario = scenarioFor(slug);
  // The visitor may have picked again while the recipes were on their way.
  if (scenario === undefined || picker.value !== slug) return;
  playground.load(scenario);
  recipeLink.textContent = 'Read this recipe';
  recipeLink.href = `/cookbook/${slug}/`;
};
picker.addEventListener('change', () => {
  pick().catch(() => {
    one('#caption').textContent = 'That recipe could not be loaded. Reload the page and try again.';
  });
});
startPairbox();
