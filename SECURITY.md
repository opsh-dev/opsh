# opsh security model

`opsh` runs commands on real servers. The safety layer is a primary feature, not an afterthought. This document describes what is enforced, what is best-effort, and where the sharp edges are.

## Threat model

In scope:

- An LLM proposing a command, host, path, or plan that could damage a server.
- Accidental operator mistakes such as targeting the wrong hosts or approving an ambiguous command.
- Secret leakage into transcripts, task files, audit logs, or LLM requests.
- A server presenting a changed SSH host key (possible MITM).
- Long-running commands that must not survive a timeout.
- A task continuing after the operator presses the kill switch.

Out of scope:

- A compromised local account, compromised SSH agent, or malicious `opsh` binary.
- A malicious remote server with valid credentials. Once authenticated, it can lie about command output.
- Protecting data from a user who deliberately approves destructive commands.
- Full shell-language semantic analysis. See "Known limitations".

## Enforced controls

### Target containment

The resolved target set is copied into every tool execution context. `run_command`, `read_file`, and `write_file` reject the entire call if any requested host is outside that set or unknown. This happens in the engine (`src/tools/executor.ts`), not only in the prompt. The model cannot expand the target set; only the operator can via `/target` or sidebar selection.

### Risk classification and approval

Every command is classified before execution. Rules live in `~/.config/opsh/rules/*.yaml` and are loaded with built-ins. User patterns extend the set; the highest matching risk wins. Unknown commands are `modifying`.

Approval profiles:

- `balanced` (default): read-only auto, modifying/destructive ask.
- `strict`: everything asks.
- `trusted`: read-only/modifying auto, destructive asks.
- `read-only`: modifying/destructive are blocked without a prompt.

`write_file` always requires approval and always shows a diff first. Multi-host targets above `confirmThreshold` require target confirmation. A denied command is remembered in memory for the session and subsequent identical commands are blocked by policy.

The agent cannot disable or edit the approval profile. The only way to change policy is to edit configuration and restart.

### Sudo and SSH secrets

- SSH passwords and key passphrases are prompted hidden, used for the connection attempt, and cached only in process memory. They are never written to disk.
- Sudo passwords are prompted hidden, stored only in `InMemorySudo`, and sent over the encrypted SSH channel via stdin. They are not put in command text, transcripts, audit lines, or model requests.
- `opsh` never writes API keys. Each model entry names an environment variable via `apiKeyEnv`; known providers fall back to `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. The persisted selected-model file contains only the model id.
- Custom/local OpenAI-compatible endpoints may be unauthenticated and may use plain HTTP on localhost. The operator is responsible for the endpoint's trustworthiness and network path. Prefer TLS and an `apiKeyEnv` for anything beyond a local machine.
- The hosts schema has no password/passphrase fields.

### Redaction

Built-in patterns cover common `password=`, `token:`, `Authorization: Bearer`, cloud/provider token prefixes, private-key blocks, and long base64-looking values. Additional patterns can be configured; they are additively merged with the built-ins. Redaction is applied to:

- user prompts before model requests;
- assistant text and tool-use inputs before they are sent back to the model;
- command output, command text, file contents, errors and summaries;
- audit entries and task history files;
- approval previews.

Prompt text typed into the TUI is not echoed unredacted into the transcript. Command output streams through the redactor before display. Secret prompts render only a masked length, never the value.

### Remote timeout kill

Commands are wrapped to start a new session/process group and print their remote PID. On timeout, `opsh` opens a separate SSH channel and sends TERM then KILL to the process group, so a remote `sleep` or build process is not merely abandoned. The integration suite verifies the PID disappears.

### Kill switch

`Ctrl+C` twice or `/stop` aborts the provider request, denies any pending interaction, aborts in-flight command promises, and triggers the remote kill path. The task is marked cancelled.

### Host key verification

`ssh.hostKeyPolicy` defaults to `strict`. `KnownHosts` parses plain, wildcard, negated, and hashed known_hosts entries. Unknown keys are refused in strict mode. `accept-new` trusts a first-seen key but still refuses a **changed** key. A mismatch is surfaced in the sidebar and connection error text; `opsh` never silently accepts a changed key.

### Audit

Every executed command is appended to `~/.local/share/opsh/audit.jsonl` as JSON Lines with task id, host, redacted command, risk, approval source, exit code, duration, timeout flag, redacted prompt, and cwd. The file is created with mode `0600`. Task history files containing fuller output are also `0600`.

### Direct commands

`/run` lets the operator execute a command without the LLM. It is not a bypass: target containment, multi-host confirmation, risk classification, approval profiles, sudo prompting, timeouts, remote kill, redaction, and audit logging all still apply. The only difference is that no model request is made and no plan is required for an explicit operator-supplied command.

## Known limitations

1. **Pattern classification is not a shell parser.** A command can evade rules through aliases, variables, `eval`, base64 decoding, scripts fetched at runtime, custom binaries, language interpreters, or unusual quoting. The safe default for unknown commands is `modifying`, which requires approval, but a destructive command can still masquerade as modifying. Operators must review destructive-looking commands.
2. **The model sees command output.** Redaction is pattern-based. If a secret does not look like a known pattern, it may reach the model or the transcript. Treat output from sensitive files as sensitive; use `read_file` sparingly and prefer narrow commands.
3. **Prompt injection.** Remote command output is untrusted text. A malicious file could contain instructions aimed at the model. The engine still enforces target and approval rules, but the model may propose misleading steps. Review plans and approvals.
4. **Approval fatigue.** Approving many commands quickly can defeat the purpose. `trusted` and disabled multi-host confirmation reduce friction at the cost of safety.
5. **Sudo model.** `opsh` assumes `sudo -S` accepts a password on stdin. Passwordless sudo, custom sudoers prompts, OTP, or hardware tokens may not work. A compromised process memory can reveal temporarily cached secrets.
6. **SSH agent use.** `opsh` uses the agent socket but does not enable agent forwarding. The security of the agent itself is the operator's responsibility.
7. **Known_hosts parsing** covers common OpenSSH formats. Certificate-authority lines are skipped rather than validated; revoked markers cause refusal. Exotic key types or custom verification callbacks are not supported.
8. **Host identity changes on legitimate rebuilds.** After rebuilding a server, strict mode will refuse until the operator verifies the new fingerprint out of band and edits `known_hosts`. That friction is intentional.
9. **Audit integrity.** The audit log is append-only by convention, not cryptographically signed, fsynced per line, or protected against a local attacker with write access. Rotate it externally if needed.
10. **Task history and transcripts.** Full redacted outputs are stored in task JSON files. They may contain sensitive infrastructure details that are not recognized as secrets.
11. **Terminal output.** Remote output is displayed as text, but `opsh` does not sanitize every possible terminal control sequence. Use a modern terminal and avoid running commands that emit hostile escape sequences.
12. **Provider support.** Anthropic, OpenAI, and OpenAI-compatible endpoints are implemented. Other APIs (for example native Gemini, Bedrock, or vendor-specific local protocols) need a new `LLMProvider` implementation and should be security-reviewed.
13. **Local inference trust.** A custom model server sees the same prompts, host metadata, command text, and redacted output as a hosted provider. If it is remote or untrusted, it can log or leak that data. Tool-call behavior and safety still depend on the model; opsh's target/approval gates remain enforced.
14. **Denylist lifetime.** A denied command is remembered for the current process only. Restarting `opsh` clears it. This is deliberate so policy is always operator-controlled.
15. **No OS sandbox.** Commands run with the remote user's (or sudo's) full privileges. `opsh` does not use containers, seccomp, or least-privilege wrappers on the remote side.

## Reporting

If you find a way for the model to execute on a host outside the target set, bypass approval for a modifying/destructive command, recover a sudo/SSH secret from logs/transcripts/LLM requests, or silently accept a changed host key, treat it as a security bug. Open an issue with a minimal reproduction and avoid including live credentials.
