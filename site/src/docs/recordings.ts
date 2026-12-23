// The recordings of a step: a still, and a short clip that plays only when it
// is asked for.
//
// The page has the still and a link to the clip, so without script the link
// opens the clip by itself. Here the link becomes a button that puts the clip
// where the still is, and takes it away again. While the clip is on its way the
// button says so, and a press then calls it off.
//
// A clip is an animated image, not a video. The host of the site answers no
// request for a part of a file, and Safari plays no video from such a host. As
// an image it plays everywhere, and the content policy stays as strict as it is.

import { all, one, oneOf } from '../dom';

type State = 'still' | 'loading' | 'playing';

/** The step a recording stands in, as its heading says it: "step 4, Send your rule file". */
const stepOf = (screen: HTMLElement): string => {
  const heading = screen.closest('li')?.querySelector('h3')?.textContent ?? '';
  return heading.trim().replace(/^(\d+)\.\s*/, 'step $1, ');
};

const start = (screen: HTMLElement): void => {
  const picture = oneOf(HTMLImageElement, 'img', screen);
  const link = oneOf(HTMLAnchorElement, '.play', screen);
  const still = picture.src;
  const clip = link.href;
  const step = stepOf(screen);

  const play = document.createElement('button');
  play.type = 'button';
  play.className = link.className;
  play.append(...link.childNodes);
  link.replaceWith(play);
  const words = one('span', play);
  const says: Readonly<Record<State, string>> = { still: words.textContent, loading: 'Loading', playing: 'Stop' };

  let state: State = 'still';
  let plays = 0;
  const show = (next: State): void => {
    state = next;
    play.dataset['playing'] = String(next !== 'still');
    words.textContent = says[next];
    // The name starts with the words on the button, and says which of the recordings it is for.
    play.setAttribute('aria-label', `${says[next]}: ${step}`);
  };
  show('still');

  play.addEventListener('click', () => {
    if (state !== 'still') {
      show('still');
      picture.src = still;
      return;
    }
    plays += 1;
    show('loading');
    // A browser may go on with an image it has where that image stopped, so each play has an address of its own.
    // What follows the # is not sent to the host: the clip is downloaded once and then comes from the cache.
    picture.src = `${clip}#play=${String(plays)}`;
  });
  picture.addEventListener('load', () => {
    if (state === 'loading') show('playing');
  });
  // A clip that does not load gives the still back.
  picture.addEventListener('error', () => {
    if (state === 'still') return;
    show('still');
    picture.src = still;
  });
};

export const startRecordings = (): void => {
  all('.shot .screen').forEach(start);
};
