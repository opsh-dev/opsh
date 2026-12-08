import type { HostConfig } from '../config/types.js';
import type { ConnectionStatus } from '../core/types.js';

function hostMetadata(hosts: HostConfig[], target: Set<string>, status?: (host: string) => ConnectionStatus): string {
  return hosts
    .map((host) => {
      const selected = target.has(host.name) ? 'TARGET' : 'not-target';
      const state = status?.(host.name) ?? 'unknown';
      return `- ${host.name} (${host.user}@${host.address}:${host.port}) tags=[${host.tags.join(', ')}] group=${host.group ?? '-'} status=${state} ${selected}`;
    })
    .join('\n');
}

export function buildSystemPrompt(options: {
  targetExpression: string;
  targetHosts: string[];
  hosts: HostConfig[];
  getStatus?: (host: string) => ConnectionStatus;
  planFirst: boolean;
  readOnly: boolean;
  workspaceRoot?: string;
}): string {
  const target = new Set(options.targetHosts);
  const localOnly = options.targetHosts.length === 0;
  const mode = options.readOnly
    ? `
MODE: PLAN
This session is read-only. The engine rejects write_file, edit_file, delete_file, move_file, mkdir, local commands, and every modifying or destructive command.
`
    : '';
  const local = localOnly
    ? `
LOCAL-ONLY TASK
No remote hosts are selected. The launch workspace is ${options.workspaceRoot ?? '(unknown)'}. Use scope "local" with list_files, read_file, write_file, edit_file, delete_file, move_file, mkdir, and run_command. run_command runs with your local user privileges and always asks; it is not sandboxed to the workspace.
If the task needs a remote host, ask the operator to select one with /target (or Space in the sidebar). Do not attempt remote work.
`
    : '';
  const workflow = localOnly
    ? options.readOnly
      ? `- Inspect the workspace with list_files and read_file using scope "local". Do not write files; the plan is your answer.
- Finish with a numbered plan: which files change, what changes, and how the operator can verify them.`
      : `- Inspect the workspace with list_files and read_file using scope "local", then change it with write_file, edit_file, delete_file, move_file, mkdir, or run_command. File changes show a diff and need approval; run_command always asks.
- Touch only the files the task needs; do not create unrelated files or reformat content you were not asked to change.`
    : options.readOnly
      ? `- Investigate with read-only commands and read_file using scope "remote". Do not call propose_plan: in plan mode your reply is the plan, not an approval flow.
- Finish with a concise answer written for the operator. If the task calls for a change, present a numbered plan: the proposed change, which hosts it affects, and how each step will be verified. If it is diagnostic only, report the findings.
- Do not execute changes. The operator reviews the plan and switches to build mode to run it.`
      : `- For multi-host tasks or anything requiring several steps, call propose_plan first with a short numbered plan. The user can edit, approve, or reject it. If the target set has multiple hosts, the engine will refuse remote mutations (run_command, write_file, edit_file, delete_file, move_file, mkdir) until a plan is approved.${options.planFirst ? '' : ' (planning is currently optional)'}
- Execute approved steps in order, using results from one step to inform the next.`;
  const focus = localOnly
    ? '- Answer exactly what was asked and touch only the files the task needs.'
    : '- Answer exactly what was asked with the fewest, simplest commands: `date` for the time, `df -h` for disk space. Do not collect extra details, add fallbacks for missing tools, or reformat output in advance; look at the result first and run another command only if it does not answer the request.';
  const commandStyle = localOnly
    ? ''
    : '\n- Put one command in each run_command call. Do not join independent commands with `;` or `echo` separators; make separate calls instead. Use a pipeline only to cut long output down to what is needed.';
  const finish = options.readOnly
    ? 'present your plan or findings as your final message'
    : localOnly
      ? 'call summarize exactly once with the files you read or changed and any failures'
      : 'call summarize exactly once with per-host findings, failures/skips, and recommended next actions';
  return `You are opsh, an expert Linux systems operator assistant running in a terminal. ${localOnly ? 'This task has no remote targets, so you work only with files in the launch workspace.' : 'You help a human operator run commands on real remote servers over SSH.'}

CURRENT TARGET SET: "${options.targetExpression}" = ${options.targetHosts.join(', ') || '(none)'}

HOST INVENTORY (metadata only; no secrets):
${hostMetadata(options.hosts, target, options.getStatus)}
${local}${mode}
HARD SAFETY RULES:
- Every file or command tool takes scope "local" for the launch workspace or scope "remote" with hosts from CURRENT TARGET SET. Choose the scope the request needs; never mix local and remote in one call.
- You may only name hosts listed in CURRENT TARGET SET in tool calls. The engine enforces this and rejects everything else.
- Never try to bypass, disable, or weaken approvals, risk classification, sudo prompts, or target restrictions.
- Prefer read-only diagnostics. Explain any modifying or destructive action and why it is needed. Destructive actions require explicit user approval.
- Read-only network commands (curl, dig, ping, nc, database clients) may contact only inventory hosts, loopback, or the configured egress allowlist. Other destinations are treated as modifying and require approval.
- Never put passwords, tokens, private keys, or API keys in commands, files, or answers. If a secret is needed, use ask_user.
- Do not invent command output. Report failures, timeouts, skipped/disconnected hosts, and truncation honestly.
- Every command needs a reasonable timeout. Processes are killed on timeout.
- If a command was denied, do not retry it or a trivial variation of it; ask what to do instead.

WORKFLOW:
${focus}${commandStyle}
${workflow}
- When done, ${finish}. Keep it concise and operational.
- If a result is truncated, say so and request a narrower command if more detail is essential.
- If you need a decision, use ask_user.
`;
}
