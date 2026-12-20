import type { ApprovalDecision, ApprovalRequest, Approver } from '../core/types.js';

/** Explicit, non-interactive consent. Anything not granted is denied, never prompted. */
export interface HeadlessApprovalOptions {
  allowModifying: boolean;
  allowDestructive: boolean;
  allowPlan: boolean;
  /** Approve reads of private keys, credentials, and process secrets. */
  allowSensitiveRead?: boolean;
}

/**
 * Answers approval requests from flags instead of a terminal. Denials are
 * ordinary decisions, so the model sees a blocked tool result and can adapt.
 */
export class HeadlessApprover implements Approver {
  constructor(private readonly allow: HeadlessApprovalOptions) {}

  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    switch (request.kind) {
      case 'question':
        return {
          approved: true,
          source: 'auto',
          answer: request.options?.[0] ?? 'No interactive user is available.',
        };
      case 'plan':
      case 'runbook':
        return this.decide(this.allow.allowPlan);
      case 'read-file':
      case 'runbook-save':
      case 'local-read':
      case 'local-write':
      case 'local-delete':
      case 'local-move':
      case 'local-mkdir':
      case 'local-exec':
      case 'transfer':
        return this.decide(false);
      case 'write-file':
        return this.decide(
          request.risk === 'destructive'
            ? this.allow.allowDestructive
            : this.allow.allowModifying,
        );
      case 'mcp':
        return this.decide(
          request.risk === 'destructive'
            ? this.allow.allowDestructive
            : this.allow.allowModifying,
        );
      case 'sudo':
        return this.decide(false);
      case 'command': {
        const risk = request.risk ?? 'modifying';
        if (risk === 'read-only') {
          // A proven read-only command that touches a private key or account
          // database still needs the sensitive-read grant.
          return request.capabilities?.includes('fs.read.sensitive')
            ? this.decide(this.allow.allowSensitiveRead ?? false)
            : { approved: true, source: 'auto' };
        }
        if (risk === 'destructive') return this.decide(this.allow.allowDestructive);
        return this.decide(this.allow.allowModifying);
      }
      default:
        // Unknown request kinds must never be approved by omission.
        return this.decide(false);
    }
  }

  private decide(allowed: boolean): ApprovalDecision {
    return allowed ? { approved: true, source: 'user' } : { approved: false, source: 'policy' };
  }
}
