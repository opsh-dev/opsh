import type { ApprovalRequest } from './types.js';

/**
 * A plan and a rolling runbook list the exact commands they cover, so a plain
 * approval already grants that list. Other requests need the separate
 * "allow for task" answer.
 */
export function approvalIncludesGrant(request: Pick<ApprovalRequest, 'kind'>): boolean {
  return request.kind === 'plan' || request.kind === 'runbook';
}
