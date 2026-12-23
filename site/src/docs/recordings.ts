// The recordings of a step: a still, and a short clip that plays only when it
// is asked for.
//
// The page has the still and a link to the clip, so without script the link
// opens the clip by itself. Here the link becomes a button that puts the clip
// where the still is, and takes it away again.
//
// A clip is an animated image, not a video. The host of the site answers no
// request for a part of a file, and Safari plays no video from such a host. As
// an image it plays everywhere, and the content policy stays as strict as it is.

import { all, one, oneOf } from '../dom';

const start = (screen: HTMLElement): void => {
  const picture = oneOf(HTMLImageElement, 'img', screen);
  const link = oneOf(HTMLAnchorElement, '.play', screen);
  const still = picture.src;
  const clip = link.href;

  const play = document.createElement('button');
  play.type = 'button';
  play.className = link.className;
  play.append(...link.childNodes);
  link.replaceWith(play);
  const words = one('span', play);
  const offer = words.textContent;

  let playing = false;
  let plays = 0;
  const show = (on: boolean): void => {
    playing = on;
    play.dataset['playing'] = String(on);
    words.textContent = on ? 'Stop' : offer;
    // A browser goes on with an image it has where that image stopped. Another address starts it at the beginning.
    picture.src = on ? `${clip}?play=${String(plays)}` : still;
  };
  play.addEventListener('click', () => {
    plays += 1;
    show(!playing);
  });
  // A clip that does not load gives the still back.
  picture.addEventListener('error', () => {
    if (playing) show(false);
  });
};

export const startRecordings = (): void => {
  all('.shot .screen').forEach(start);
};
