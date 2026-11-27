import type { Decision, Evaluation } from './schema';

/**
 * Decides allow, ask or block for one message or reply.
 *
 * `rules` is `unknown` on purpose: it comes from a file, and checking it is part
 * of the decision. Any problem with it, or any error while deciding, blocks.
 *
 * Not implemented yet. Until it is, everything is blocked. The expected
 * behavior is in test/policy-examples.test.ts.
 */
export const evaluate: (rules: unknown, input: Evaluation) => Decision = () => ({
  outcome: 'block',
  reasons: [{ code: 'not_implemented' }],
});
