// Most tests look only at what the pipeline and the approvals log. This
// gives them those entries with their fields, and fails loudly if another
// kind of entry is among them.

import type { ApprovalEvent, DecisionEvent, LogEntry } from '../../src/store/index';

export type PipelineEntry = Omit<LogEntry, 'event'> & { event: DecisionEvent | ApprovalEvent };

export function pipelineOnly(entries: LogEntry[]): PipelineEntry[] {
  for (const entry of entries) {
    if (entry.event.type !== 'decision' && entry.event.type !== 'approval') {
      throw new Error(`entry ${String(entry.seq)} is a ${entry.event.type}, not a pipeline entry`);
    }
  }
  return entries as PipelineEntry[];
}
