import { mixedFamilyError, profileLabel, type TargetProfile } from '../core/profile.js';
import type { TargetRuntime } from '../core/targetRuntime.js';
import { maxAssessment, type RiskAssessment } from '../safety/risk.js';
import {
  renderCommand,
  resolveStepHosts,
  type RenderedRunbookStep,
  type RunbookDocument,
} from './runbooks.js';

export type RunbookShell = 'sh' | 'powershell' | 'vendor';

export type RunbookTargetCheck =
  | { ok: true; profiles: TargetProfile[]; shell: RunbookShell }
  | { ok: false; reason: string };

function runbookShell(profile: TargetProfile): RunbookShell {
  return profile.family === 'windows' ? 'powershell' : profile.family === 'vendor' ? 'vendor' : 'sh';
}

/** Validate the runbook target set and pick the language its steps use. */
export function checkRunbookTargets(
  targets: TargetRuntime,
  targetHosts: readonly string[],
): RunbookTargetCheck {
  const profiles = targetHosts.map((host) => targets.profile(host));
  const unresolvedHosts = targetHosts.filter((_host, index) => !profiles[index]!.resolved);
  if (unresolvedHosts.length > 0) {
    return {
      ok: false,
      reason: `Platform detection is incomplete for ${unresolvedHosts.join(', ')}. Set platform/shell or retry auto-detection.`,
    };
  }
  const unsupported = profiles.find((profile) => !profile.supportsExec);
  if (unsupported) {
    return {
      ok: false,
      reason: `${profileLabel(unsupported)} has no command execution; a runbook cannot run there.`,
    };
  }
  const familyError = mixedFamilyError(profiles);
  if (familyError) return { ok: false, reason: familyError };
  return { ok: true, profiles, shell: runbookShell(profiles[0]!) };
}

export interface RunbookStepClassifier {
  classify(command: string, profile?: TargetProfile): RiskAssessment;
}

/** Render and classify every step with the same rules used by the runner and CLI preview. */
export function classifyRunbookSteps(options: {
  runbook: RunbookDocument;
  variables: Readonly<Record<string, string>>;
  targets: TargetRuntime;
  targetHosts: readonly string[];
  /** Hosts a resumed rollout already finished; steps resolve against the full target without them. */
  completedHosts?: ReadonlySet<string>;
  shell: RunbookShell;
  classifier: RunbookStepClassifier;
}): RenderedRunbookStep[] {
  const { runbook, variables, targets, targetHosts, shell, classifier } = options;
  return runbook.steps.map((step) => {
    const command = renderCommand(step.command, variables, shell);
    const hosts = resolveStepHosts(step, targets.hosts, targetHosts).filter(
      (host) => !options.completedHosts?.has(host),
    );
    const assessments = hosts.map((host) => classifier.classify(command, targets.profile(host)));
    return {
      name: step.name,
      command,
      hosts,
      risk: maxAssessment(assessments).level,
      sudo: step.sudo === true,
      when: step.when ?? 'always',
      on_failure: step.on_failure ?? 'stop',
    };
  });
}
