// The one place the hub asks the policy for a decision. Default deny: if the
// rules cannot be loaded, if the policy throws, or if what it returns is not a
// well-formed decision, the answer is block.

import type { Decision, Evaluation, Outcome, Reason } from '../policy';

/** The policy's `evaluate`, or a stand-in with the same shape in tests. */
export type Evaluate = (rules: unknown, input: Evaluation) => Decision;

export interface DecideDeps {
  /** The owner's rule file: parsed, but not checked. Checking it is the policy's job. */
  loadRules: () => unknown;
  evaluate: Evaluate;
}

const blockedOnError = (): Decision => ({ outcome: 'block', reasons: [{ code: 'error' }] });

const OUTCOMES: readonly unknown[] = ['allow', 'ask', 'block'] satisfies Outcome[];

function isReason(value: unknown): value is Reason {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const members = Object.entries(value);
  return (
    members.some(([name, member]) => name === 'code' && typeof member === 'string') &&
    members.every(([, member]) => ['string', 'number', 'boolean'].includes(typeof member))
  );
}

/** Returns the decision if it is one, and a block if it is anything else. */
function checked(value: unknown): Decision {
  if (typeof value !== 'object' || value === null) return blockedOnError();
  const { outcome, reasons, text } = value as Record<string, unknown>;
  if (!OUTCOMES.includes(outcome)) return blockedOnError();
  if (!Array.isArray(reasons) || !reasons.every(isReason)) return blockedOnError();
  if (outcome === 'block') return { outcome, reasons };
  // An allow or an ask must say what text to deliver.
  if (typeof text !== 'string') return blockedOnError();
  return { outcome: outcome as Outcome, reasons, text };
}

export async function decide(deps: DecideDeps, input: Evaluation): Promise<Decision> {
  try {
    const rules = await deps.loadRules();
    return checked(deps.evaluate(rules, input));
  } catch {
    return blockedOnError();
  }
}
