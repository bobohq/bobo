// hub: the HTTP surface. MCP endpoint, sign-in, approvals and doorbells.
// Runs every message through the pipeline described in ARCHITECTURE.md.

export { createHub, DEFAULT_MAX_BODY_BYTES } from './app';
export type { HubOptions } from './app';
export { PRODUCT_NAME } from './brand';
export { generateKey, hashKey, identify, registerBot } from './keys';
export type { Caller } from './keys';
export { botsInRuleFile } from './registration';
