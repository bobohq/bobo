// hub: the HTTP surface. MCP endpoint, sign-in, approvals and doorbells.
// Runs every message through the pipeline described in ARCHITECTURE.md.

export { createHub, DEFAULT_MAX_BODY_BYTES } from './app';
export type { HeldNotice, Hub, HubOptions } from './app';
export {
  approvalLinks,
  APPROVALS_PATH,
  DEFAULT_HOLD_MS,
  DEFAULT_LINK_MS,
  expireHeld,
  listWaiting,
  MIN_APPROVAL_SECRET_LENGTH,
} from './approvals';
export type { Answer, ApprovalLinks, LinkClaim, LinkPair } from './approvals';
export { PRODUCT_NAME } from './brand';
export { AUTHORIZE_PATH, connectRoutes, OAUTH_SCOPE } from './connect';
export type { ConnectBindings, ConnectDeps, ConnectOAuth, GrantProps } from './connect';
export type { Evaluate } from './decide';
export { isDoorbellUrl, parseDoorbells, QUIET_MS, RING_HINT } from './doorbell';
export type { Doorbell } from './doorbell';
export { MAX_WAIT_SECONDS } from './waiting';
export type { ReplyWait } from './waiting';
export { INBOX_NOTICE } from './envelope';
export type { Envelope, InboxPage } from './envelope';
export { generateKey, hashKey, identify, NO_KEY_IN_USE, registerBot, registeredCaller } from './keys';
export type { Caller } from './keys';
export { withName } from '../policy';
export { OAUTH_PREFIX, oauthKv } from './oauth-store';
export type { OAuthKv } from './oauth-store';
export { isOwner, newEnrollLink, OWNER_PATH, safeNext, SESSION_COOKIE } from './owner';
export { DEFAULT_MAX_TEXT_BYTES, submit } from './pipeline';
export type { HubReason, PipelineDeps, Receipt, Submission } from './pipeline';
export {
  addressSubject,
  BOT_PER_HOUR,
  BOT_PER_MINUTE,
  DEFAULT_RATE_LIMITS,
  OPEN_PER_ADDRESS,
  OPEN_PER_HUB,
  take,
  takeOpen,
  tooMany,
} from './rate';
export type { Limit, RateLimits, Taken, Use } from './rate';
export { botsInRuleFile, keepNames } from './registration';
export { MAX_RULE_FILE_BYTES, parseRuleFile } from './rules';
export type { RuleFileProblem, RuleFileResult } from './rules';
