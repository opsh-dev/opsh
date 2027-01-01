import { auditPath, configDir, sessionsDir } from '../util/paths.js';

export interface CliUsageEntry {
  command: string;
  summary: string;
}

export interface CliOptionEntry {
  flags: string;
  description?: string;
}

export interface CliOptionGroup {
  title: string;
  options: readonly CliOptionEntry[];
}

export interface CliCommandSpec {
  name: string;
  usage: readonly CliUsageEntry[];
  optionGroups?: readonly CliOptionGroup[];
  handler: (args: string[]) => Promise<void>;
}

const TUI_USAGE: readonly CliUsageEntry[] = [
  { command: '', summary: 'start the TUI (opens the most recent session)' },
  { command: '--continue', summary: 'resume the most recent session' },
  { command: '--session <id>', summary: 'resume a specific session' },
  { command: '--no-daemon', summary: 'run tasks in a private server that stops with the TUI' },
];

export const COMMAND_SPECS: readonly CliCommandSpec[] = [
  {
    name: 'sessions',
    usage: [
      { command: 'sessions list', summary: 'list saved sessions' },
      { command: 'sessions export <id>', summary: 'print a saved session as JSON' },
      { command: 'sessions remove <id>', summary: 'delete a saved session' },
    ],
    handler: async (args) => (await import('./commands/sessions.js')).cmdSessions(args),
  },
  {
    name: 'runs',
    usage: [
      { command: 'runs list', summary: 'list recorded command runs' },
      { command: 'runs show <id>', summary: 'print one run record as JSON' },
      { command: 'runs kill <id> --yes', summary: 'kill an orphaned run on its host' },
    ],
    handler: async (args) => (await import('./commands/runs.js')).cmdRuns(args),
  },
  {
    name: 'exec',
    usage: [{ command: 'exec --target <expr> [options] "<prompt>"', summary: 'run one agent task without the TUI' }],
    optionGroups: [
      {
        title: 'exec options',
        options: [
          { flags: '--target <expr>', description: 'hosts to act on (required)' },
          { flags: '--mode plan|build', description: 'approval mode (defaults to approval.profile)' },
          { flags: '--model <id>', description: 'model to use (defaults to the active model)' },
          { flags: '--session <id>', description: "carry a saved session's context" },
          { flags: '--allow-modifying', description: 'approve modifying commands and file writes' },
          { flags: '--allow-destructive', description: 'approve destructive commands' },
          { flags: '--allow-plan', description: 'approve plans' },
          { flags: '--allow-sensitive-read', description: 'approve reads of keys, credentials, and secrets' },
          { flags: '--json', description: 'print agent events as JSON lines' },
          { flags: '--detach', description: 'start the run in the daemon, print its id, and exit' },
          {
            flags: '--daemon | --no-daemon',
            description: 'run in the shared daemon (starting it), or in a private server for this command; by default a running daemon is used',
          },
        ],
      },
    ],
    handler: async (args) => (await import('./commands/exec.js')).cmdExec(args),
  },
  {
    name: 'daemon',
    usage: [
      { command: 'daemon start|stop|status', summary: 'manage the background daemon that keeps runs going' },
      { command: 'daemon restart [--wait]', summary: 'replace the daemon, for example after an upgrade' },
      { command: 'daemon list [--all]', summary: 'list daemon runs' },
      { command: 'daemon follow <run-id>', summary: 'replay and stream a run; answer its approvals' },
      { command: 'daemon cancel <run-id>', summary: 'cancel a daemon run' },
      { command: 'daemon serve', summary: 'run the daemon in the foreground' },
    ],
    handler: async (args) => (await import('./commands/daemon.js')).cmdDaemon(args),
  },
  {
    name: 'runbook',
    usage: [
      { command: 'runbook list', summary: 'list saved runbooks' },
      { command: 'runbook show <id>', summary: 'print one runbook' },
      { command: 'runbook validate [id] [--json]', summary: 'check runbook files without running them' },
      { command: 'runbook run <id> --target <expr> [options]', summary: 'run a saved procedure' },
      { command: 'runbook run <id> --resume <task-id>|latest', summary: 'finish a rolling run on the remaining hosts' },
    ],
    optionGroups: [
      {
        title: 'runbook run options',
        options: [
          { flags: '--target <expr>', description: 'hosts to act on (required)' },
          { flags: '--set name=value', description: 'set a runbook variable (repeatable)' },
          { flags: '--batch <sizes>', description: 'run in batches of hosts, for example 1,25%' },
          { flags: '--max-failures <n>', description: 'stop when more hosts than this fail (default 0)' },
          { flags: '--pause <seconds>', description: 'wait between batches' },
          { flags: '--allow-secret-command', description: 'allow local secret-source commands from the runbook' },
          { flags: '--mode plan|build', description: 'approval mode (defaults to approval.profile)' },
          { flags: '--dry-run', description: 'print resolved steps and risks without executing' },
          { flags: '--allow-modifying', description: 'approve modifying commands' },
          { flags: '--allow-destructive', description: 'approve destructive commands' },
          { flags: '--allow-plan', description: 'accepted for older scripts; no effect' },
          { flags: '--allow-sensitive-read', description: 'approve reads of keys, credentials, and secrets' },
          { flags: '--json', description: 'print events as JSON lines' },
          { flags: '--daemon | --no-daemon', description: 'as for exec' },
        ],
      },
    ],
    handler: async (args) => (await import('./commands/runbook.js')).cmdRunbook(args),
  },
  {
    name: 'attach',
    usage: [{ command: 'attach <host> [command]', summary: 'open an interactive terminal on a host' }],
    handler: async (args) => (await import('./commands/attach.js')).cmdAttach(args),
  },
  {
    name: 'hosts',
    usage: [
      { command: 'hosts import [--update]', summary: 'import concrete hosts from ~/.ssh/config' },
      { command: 'hosts list', summary: 'list configured hosts and status' },
      { command: 'hosts add [options]', summary: 'add or replace a host in hosts.yaml' },
      { command: 'hosts detect <name> [--write]', summary: 'probe a host for its platform and default shell' },
      { command: 'hosts remove <name>', summary: 'remove a host' },
    ],
    optionGroups: [
      {
        title: 'hosts add options',
        options: [
          { flags: '--name <name> --address <host> --user <user> [--port 22]' },
          { flags: '--tags web,prod --group eu-west --key ~/.ssh/id_ed25519' },
          { flags: '--password | --keyboard-interactive | --agent --proxy-jump bastion' },
          { flags: '--proxy-command "nc -X 5 -x proxy:1080 %h %p" --host-key-alias <name>' },
          { flags: '--platform auto|linux|darwin|freebsd|windows|esxi|ios|junos|generic' },
          { flags: '--shell sh|bash|powershell|cmd|vendor' },
          { flags: '--allow-command "show version,show ip interface brief"' },
        ],
      },
    ],
    handler: async (args) => (await import('./commands/hosts.js')).cmdHosts(args),
  },
  {
    name: 'models',
    usage: [
      { command: 'models list', summary: 'list configured AI models and active selection' },
      { command: 'models use <id>', summary: 'persist the selected model id (configured or preset)' },
      { command: 'models remove <id>', summary: 'remove a model from llm.models in config.yaml' },
    ],
    handler: async (args) => (await import('./commands/models.js')).cmdModels(args),
  },
  {
    name: 'audit',
    usage: [
      { command: 'audit tail [--follow] [--json]', summary: 'show the append-only audit log' },
      { command: 'audit verify [--json]', summary: 'verify the audit hash chain' },
    ],
    handler: async (args) => (await import('./commands/audit.js')).cmdAudit(args),
  },
  {
    name: 'config',
    usage: [
      { command: 'config init', summary: 'create config, hosts, and default rule files' },
      { command: 'config validate', summary: 'validate config and print paths' },
    ],
    handler: async (args) => (await import('./commands/config.js')).cmdConfig(args),
  },
  {
    name: 'mcp',
    usage: [
      { command: 'mcp list [--json]', summary: 'list configured MCP servers and connection status' },
      { command: 'mcp add <name> [options] -- <command> [args...]', summary: 'add or update a stdio MCP server' },
      { command: 'mcp add <name> --url <url> [options]', summary: 'add or update an HTTP MCP server' },
      { command: 'mcp remove <name> [--project]', summary: 'remove an MCP server entry' },
      { command: 'mcp tools <name> [--json]', summary: 'list tools exposed by one MCP server' },
      { command: 'mcp test <name>', summary: 'connect to one MCP server and report its tools' },
    ],
    optionGroups: [
      {
        title: 'mcp add options',
        options: [
          { flags: '--command <bin> --arg <arg>', description: 'stdio server command and repeatable arguments' },
          { flags: '--url <url>', description: 'streamable HTTP MCP endpoint' },
          { flags: '--env KEY=VALUE', description: 'repeatable stdio environment override; use ${VAR} templates for secrets' },
          { flags: '--header KEY=VALUE', description: 'repeatable HTTP header; use ${VAR} templates for secrets' },
          { flags: '--read-only-tool <name>', description: 'repeatable MCP tool name the operator marks read-only' },
          { flags: '--timeout <seconds>', description: 'per-server request timeout (default 60)' },
          { flags: '--description <text>', description: 'short server description shown in listings' },
          { flags: '--disabled', description: 'store the server without connecting to it' },
          { flags: '--project', description: 'write .opsh/mcp.yaml (requires "opsh trust")' },
          { flags: '--force', description: 'replace an existing server entry' },
        ],
      },
    ],
    handler: async (args) => (await import('./commands/mcp.js')).cmdMcp(args),
  },
  {
    name: 'packages',
    usage: [
      { command: 'packages list [--json]', summary: 'list declared packages and installation state' },
      { command: 'packages add <source> [--project] [--force]', summary: 'install and declare a local, npm, or git package' },
      { command: 'packages update [source...] [--project]', summary: 'reinstall declared packages and refresh lock hashes' },
      { command: 'packages remove <source|name> [--project]', summary: 'remove a package declaration and lock entry' },
    ],
    optionGroups: [
      {
        title: 'packages options',
        options: [
          { flags: 'source', description: 'local path, npm:<package>[@version], or git:<repository>[@ref]' },
          { flags: '--project', description: 'use .opsh/packages.yaml (requires "opsh trust")' },
          { flags: '--force', description: 'replace an existing declaration in packages add' },
        ],
      },
    ],
    handler: async (args) => (await import('./commands/packages.js')).cmdPackages(args),
  },
  {
    name: 'trust',
    usage: [
      {
        command: 'trust [path] [--yes]',
        summary: 'review and trust project-scoped configuration for one workspace',
      },
    ],
    optionGroups: [
      {
        title: 'trust options',
        options: [
          { flags: '--yes', description: 'trust without asking; required when stdin is not a terminal' },
        ],
      },
    ],
    handler: async (args) => (await import('./commands/trust.js')).cmdTrust(args),
  },
  {
    name: 'untrust',
    usage: [{ command: 'untrust [path]', summary: 'remove trust for a workspace' }],
    handler: async (args) => (await import('./commands/trust.js')).cmdUntrust(args),
  },
  {
    name: 'upgrade',
    usage: [{ command: 'upgrade [--check]', summary: 'update opsh to the latest release' }],
    handler: async (args) => (await import('./commands/upgrade.js')).cmdUpgrade(args),
  },
  {
    name: 'uninstall',
    usage: [{ command: 'uninstall [--purge]', summary: 'remove opsh from this machine' }],
    handler: async (args) => (await import('./commands/uninstall.js')).cmdUninstall(args),
  },
];

const COMMANDS = new Map(COMMAND_SPECS.map((spec) => [spec.name, spec]));

export function findCommandSpec(name: string): CliCommandSpec | undefined {
  return COMMANDS.get(name);
}

function formatUsage(): string[] {
  const entries = [...TUI_USAGE, ...COMMAND_SPECS.flatMap((spec) => spec.usage)];
  const labels = entries.map((entry) => (entry.command ? `opsh ${entry.command}` : 'opsh'));
  const width = Math.max(...labels.map((label) => label.length)) + 2;
  return entries.map((entry, index) => `  ${labels[index]!.padEnd(width)}${entry.summary}`);
}

function formatOptionGroup(group: CliOptionGroup): string[] {
  const hasDescriptions = group.options.some((option) => option.description !== undefined);
  if (!hasDescriptions) {
    return [`${group.title}:`, ...group.options.map((option) => `  ${option.flags}`)];
  }
  const width = Math.max(...group.options.map((option) => option.flags.length)) + 2;
  return [
    `${group.title}:`,
    ...group.options.map(
      (option) => `  ${option.flags.padEnd(width)}${option.description ?? ''}`.trimEnd(),
    ),
  ];
}

/** Render the CLI help text from the command specs and option groups. */
export function renderHelp(version: string): string {
  const lines = [`opsh ${version} — Operator Shell`, '', 'Usage:', ...formatUsage()];
  lines.push('', 'opsh --help | --version');
  for (const spec of COMMAND_SPECS) {
    for (const group of spec.optionGroups ?? []) {
      lines.push('', ...formatOptionGroup(group));
    }
  }
  lines.push(
    '',
    `Config: ${configDir()}/config.yaml, hosts.yaml, rules/`,
    `Audit:  ${auditPath()}`,
    `Sessions: ${sessionsDir()}`,
    '',
  );
  return `${lines.join('\n')}`;
}
