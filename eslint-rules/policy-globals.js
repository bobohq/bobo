// Globals that src/policy may not touch: network, storage, timers, logging,
// and the crypto and performance objects.
//
// The rest of the code is written against web-standard globals, so the type
// checker knows them everywhere (tsconfig "lib": "WebWorker") and no longer
// keeps them out of policy. This list, given to ESLint's no-restricted-globals
// for src/policy, does. test/lint-policy-globals.test.js checks that it bites.

const names = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'BroadcastChannel',
  'Request',
  'Response',
  'Headers',
  'crypto',
  'console',
  'performance',
  'setTimeout',
  'setInterval',
  'queueMicrotask',
  'navigator',
  'caches',
  'indexedDB',
  'self',
  'postMessage',
  'importScripts',
  'Worker',
];

export const impureGlobals = names.map((name) => ({
  name,
  message: 'src/policy is pure: no I/O.',
}));
