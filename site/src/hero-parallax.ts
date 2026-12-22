// The tracks behind the headline. Each depth of the scene is its own <svg class="layer">
// with a data-d factor: as the page scrolls, a layer moves by scrollY × d, so the far
// tracks lag behind the page and the nearest rails run a little ahead of it. Only the
// first part of a scroll counts, so the drift stays shallow.
//
// The signal at the junction is drawn at "ask" and never changes: on this page a signal
// changes only when a visitor taps one on the map. A visitor who asks for less motion
// gets the scene as drawn. The scene is decoration: it is hidden from assistive
// technology, and nothing in it is an outcome of the policy engine.

import { one } from './dom';

/** Scroll past this many pixels and the layers stop moving: the hero is gone by then. */
const RANGE = 420;

export const startHeroParallax = (): void => {
  const scene = one('.hero-scene');
  const layers = [...scene.querySelectorAll('.layer')]
    .filter((layer) => layer instanceof SVGSVGElement)
    .map((layer) => ({ layer, d: Number(layer.dataset['d'] ?? 0) }));
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Read scrollY once a frame, write one transform per layer, nothing else.
  let queued = false;
  let last = -1;
  const frame = (): void => {
    queued = false;
    const y = calm.matches ? 0 : Math.min(Math.max(window.scrollY, 0), RANGE);
    if (y === last) return;
    last = y;
    for (const { layer, d } of layers) layer.style.transform = `translate3d(0,${(y * d).toFixed(1)}px,0)`;
  };
  const queue = (): void => {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(frame);
  };
  window.addEventListener('scroll', queue, { passive: true });
  calm.addEventListener('change', queue);
  frame();
};
