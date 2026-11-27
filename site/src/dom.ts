// Small helpers for finding elements. The page's markup is fixed, so a missing
// element, or one of the wrong kind, is a bug in the page: fail loudly instead
// of carrying on without it.

type Kind<T extends Element> = abstract new () => T;

/** The one element a selector must match, checked to be of the kind asked for. */
export const oneOf = <T extends Element>(kind: Kind<T>, selector: string, root: ParentNode = document): T => {
  const found = root.querySelector(selector);
  if (!(found instanceof kind)) throw new Error(`missing element: ${selector}`);
  return found;
};

export const one = (selector: string, root: ParentNode = document): HTMLElement =>
  oneOf(HTMLElement, selector, root);

export const button = (selector: string, root: ParentNode = document): HTMLButtonElement =>
  oneOf(HTMLButtonElement, selector, root);

export const all = (selector: string, root: ParentNode = document): HTMLElement[] =>
  [...root.querySelectorAll(selector)].filter((found) => found instanceof HTMLElement);
