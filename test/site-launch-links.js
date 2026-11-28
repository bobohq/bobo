// Shared by the site tests that hold every link to the site itself.
//
// Once bobo is open, the pages carry a few links out: the ones listed in
// site/src/launch.ts. test/site-launch.test.js checks those. The other tests
// look at a page without them, so "a link stays on the site" keeps its
// meaning in both states. Before the launch there is nothing to take out.

import { LAUNCH_LINKS, LAUNCH_STATE } from '../site/src/launch';

const LINKS = new Set(Object.values(LAUNCH_LINKS));

/** A page without the links that open at launch. Any other link out stays in, and fails its test. */
export const withoutLaunchLinks = (markup) =>
  LAUNCH_STATE === 'launched'
    ? markup.replace(/<a\b[^>]*\shref="([^"]*)" rel="noopener">[^<]*<\/a>/g, (link, href) => (LINKS.has(href) ? '' : link))
    : markup;
