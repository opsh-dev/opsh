import type { OpshConfig, RiskRule } from './types.js';
import { auditPath, defaultKnownHostsPath } from './paths.js';

export const OPSH_VERSION = '0.1.0';

export const DEFAULT_REDACTION_PATTERNS: string[] = [
  "(?i)(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|authorization)[\"']?\\s*[:=]\\s*(?:bearer\\s+)?(\"[^\"]*\"|'[^']*'|[^\\s,;]+)",
  '(?i)(bearer)\\s+[A-Za-z0-9._~+/=-]{12,}',
  '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----',
  '\\bsk-ant-[A-Za-z0-9_-]{16,}\\b',
  '\\bsk-[A-Za-z0-9]{20,}\\b',
  '\\bgh[pousr]_[A-Za-z0-9]{20,}\\b',
  '\\bAKIA[0-9A-Z]{16}\\b',
  '\\bxox[abprs]-[A-Za-z0-9-]{10,}\\b',
  '\\b[A-Za-z0-9+/]{64,}={0,2}\\b',
];

export const DEFAULT_CONFIG: OpshConfig = {
  app: {
    connectMode: 'lazy',
    concurrency: 10,
    confirmThreshold: 1,
    commandTimeoutMs: 60_000,
    maxToolIterations: 25,
    maxOutputBytes: 16_384,
    failFast: false,
    reconnect: {
      enabled: true,
      initialDelayMs: 1_000,
      maxDelayMs: 30_000,
      maxAttempts: 8,
    },
    redactionPatterns: DEFAULT_REDACTION_PATTERNS,
  },
  llm: {
    provider: 'anthropic',
    model: '',
    apiKeyEnv: 'OPSH_ANTHROPIC_API_KEY',
    models: [],
    active: '',
    maxTokens: 4096,
    maxTokensPerTask: 200_000,
    maxCostUsd: 2,
    inputCostPerMTok: 3,
    outputCostPerMTok: 15,
    temperature: 0,
    requestTimeoutMs: 120_000,
    maxRetries: 2,
    retryBaseDelayMs: 500,
    promptCaching: true,
  },
  ssh: {
    knownHostsFile: defaultKnownHostsPath(),
    hostKeyPolicy: 'strict',
    keepaliveIntervalMs: 15_000,
    keepaliveCountMax: 3,
    connectTimeoutMs: 15_000,
  },
  approval: {
    profile: 'balanced',
    autoApproveReadOnly: true,
    confirmMultiHost: true,
    planFirst: true,
  },
  audit: {
    enabled: true,
    path: auditPath(),
  },
  ui: {
    color: true,
    terminalTitle: true,
    thinking: false,
  },
};

export const DEFAULT_RISK_RULES: RiskRule[] = [
  {
    id: 'rm-recursive',
    description: 'Recursive file removal',
    risk: 'destructive',
    pattern: '\\brm\\b(?=[^\\n]*(?:-[A-Za-z]*[rR]|--recursive))',
    reason: 'Recursive removal can delete large amounts of data.',
  },
  {
    id: 'rm-forced',
    description: 'Forced file removal',
    risk: 'destructive',
    pattern: '\\brm\\b(?=[^\\n]*(?:-[A-Za-z]*[fF]|--force))',
    reason: 'Forced removal bypasses safety checks.',
  },
  {
    id: 'mkfs',
    description: 'Filesystem creation/format',
    risk: 'destructive',
    pattern: '\\b(mkfs(\\.[a-z0-9]+)?|mke2fs|wipefs)\\b',
    reason: 'Formatting a filesystem destroys its contents.',
  },
  {
    id: 'dd-write',
    description: 'Raw device copy with dd',
    risk: 'destructive',
    pattern: '\\bdd\\s+[^\\n]*\\b(of|if)=',
    reason: 'dd can overwrite disks and devices.',
  },
  {
    id: 'shutdown',
    description: 'Shutdown, reboot, or halt',
    risk: 'destructive',
    pattern: '\\b(shutdown|reboot|poweroff|halt)\\b|\\binit\\s+0\\b|\\bsystemctl\\s+(poweroff|reboot|halt)\\b',
    reason: 'This takes the host down.',
  },
  {
    id: 'service-stop',
    description: 'Stopping or disabling a service',
    risk: 'destructive',
    pattern: '\\bsystemctl\\s+(stop|disable|mask|kill)\\b|\\bservice\\s+\\S+\\s+stop\\b',
    reason: 'Stopping a service can cause an outage.',
  },
  {
    id: 'sql-destructive',
    description: 'Destructive SQL',
    risk: 'destructive',
    pattern: '\\b(DROP\\s+(TABLE|DATABASE|SCHEMA|USER)|TRUNCATE\\s+TABLE)\\b|\\bDELETE\\s+FROM\\b(?![\\s\\S]*\\bWHERE\\b)',
    flags: 'is',
    reason: 'Schema/data deletion is destructive.',
  },
  {
    id: 'etc-boot-write',
    description: 'Write to system configuration',
    risk: 'destructive',
    pattern: '(?:(?:>|>>)\\s*|\\btee\\s+(?:-a\\s+)?|\\bsed\\s+-i\\b[^\\n]*|\\b(?:cp|mv|install|rm|ln)\\b[^\\n]*)\\s*(?:/etc/|/boot/)',
    reason: 'Changes to /etc or /boot can make a host unbootable or inaccessible.',
  },
  {
    id: 'package-remove',
    description: 'Package removal',
    risk: 'destructive',
    pattern: '\\b(apt|apt-get|dnf|yum|zypper|pacman)\\b[^\\n]*\\b(remove|purge|erase|autoremove)\\b',
    reason: 'Removing packages may break services.',
  },
  {
    id: 'firewall-flush',
    description: 'Firewall reset or flush',
    risk: 'destructive',
    pattern: '\\b(iptables|ip6tables|nft)\\b[^\\n]*(?:^|\\s)(-F|--flush|flush)\\b|\\bufw\\s+disable\\b|\\bfirewall-cmd\\b[^\\n]*--remove',
    reason: 'Firewall changes can expose or lock out hosts.',
  },
  {
    id: 'find-delete',
    description: 'Find with destructive action',
    risk: 'destructive',
    pattern: '\\bfind\\b[^\\n]*\\s(-delete|-exec\\s+rm|-execdir\\s+rm)\\b',
    reason: 'find can delete or execute destructive commands across a tree.',
  },
  {
    id: 'remote-code-exec',
    description: 'Piping downloaded content into a shell',
    risk: 'destructive',
    pattern: '\\b(curl|wget)\\b[^\\n]*\\|\\s*(sudo\\s+)?(ba|z|k|da)?sh\\b',
    reason: 'Executing unverified downloaded code can compromise the host.',
  },
  {
    id: 'disk-wipe',
    description: 'Disk wiping',
    risk: 'destructive',
    pattern: '\\b(shred|fdisk|parted|sgdisk|blkdiscard)\\b',
    reason: 'Partition and disk operations can destroy data.',
  },
  {
    id: 'user-delete',
    description: 'Delete a user or group',
    risk: 'destructive',
    pattern: '\\b(userdel|groupdel)\\b',
    reason: 'Removing accounts can break access and ownership.',
  },
  {
    id: 'docker-prune',
    description: 'Docker destructive prune',
    risk: 'destructive',
    pattern: '\\bdocker\\s+(system\\s+prune|volume\\s+prune|image\\s+prune)\\b',
    reason: 'Pruning removes data and images with no undo.',
  },
  {
    id: 'kill-all',
    description: 'Broad process killing',
    risk: 'destructive',
    pattern: '\\b(killall|pkill)\\b[^\\n]*(\\s-9\\b|\\s-KILL\\b)',
    reason: 'Broad forced process kills can take down services.',
  },
  {
    id: 'fork-bomb',
    description: 'Fork bomb',
    risk: 'destructive',
    pattern: ':\\(\\)\\s*\\{\\s*:\\|:&\\s*\\}\\s*;\\s*:',
    reason: 'This is a denial-of-service command.',
  },
  {
    id: 'system-control',
    description: 'Start, restart, or reload a service',
    risk: 'modifying',
    pattern: '\\bsystemctl\\s+(start|restart|reload|reload-or-restart|enable|unmask)\\b|\\bservice\\s+\\S+\\s+(start|restart|reload)\\b',
    reason: 'Service state will change.',
  },
  {
    id: 'package-install',
    description: 'Package installation or upgrade',
    risk: 'modifying',
    pattern: '\\b(apt|apt-get|dnf|yum|zypper|pacman|snap|npm|pip|pip3)\\b[^\\n]*\\b(install|upgrade|update|add|remove)\\b',
    reason: 'Package state will change.',
  },
  {
    id: 'file-mode-owner',
    description: 'Change permissions or ownership',
    risk: 'modifying',
    pattern: '\\b(chmod|chown|chgrp|setfacl)\\b',
    reason: 'Access controls will change.',
  },
  {
    id: 'in-place-edit',
    description: 'In-place file edit or write',
    risk: 'modifying',
    pattern: '\\bsed\\s+-i\\b|\\btee\\b|(^|[^<])(>>?)\\s*[^&\\s]|\\btruncate\\b|\\bpatch\\b',
    reason: 'Files will be modified.',
  },
  {
    id: 'file-mutate',
    description: 'Create, move, copy, or delete files',
    risk: 'modifying',
    pattern: '\\b(rm|mv|cp|touch|mkdir|rmdir|ln|tar|unzip|gzip|gunzip)\\b',
    reason: 'The filesystem will be modified.',
  },
  {
    id: 'sql-modifying',
    description: 'Modifying SQL',
    risk: 'modifying',
    pattern: '\\b(INSERT\\s+INTO|UPDATE\\s+\\w+\\s+SET|ALTER\\s+TABLE|CREATE\\s+(TABLE|DATABASE|INDEX)|GRANT|REVOKE)\\b',
    flags: 'i',
    reason: 'Database contents or schema will change.',
  },
  {
    id: 'container-control',
    description: 'Container or orchestrator changes',
    risk: 'modifying',
    pattern: '\\b(docker|podman)\\s+(run|stop|start|restart|rm|kill|exec|build|pull)\\b|\\bkubectl\\s+(apply|delete|scale|rollout|edit|patch|exec)\\b',
    reason: 'Containers or workloads will change.',
  },
  {
    id: 'scheduler-change',
    description: 'Scheduler changes',
    risk: 'modifying',
    pattern: '\\bcrontab\\b|\\bat\\s+-|\\bsystemctl\\s+(enable|disable)\\b',
    reason: 'Scheduled jobs will change.',
  },
  {
    id: 'firewall-change',
    description: 'Firewall changes',
    risk: 'modifying',
    pattern: '\\b(iptables|ip6tables|nft|ufw|firewall-cmd)\\b',
    reason: 'Network access rules will change.',
  },
  {
    id: 'user-change',
    description: 'User or password changes',
    risk: 'modifying',
    pattern: '\\b(useradd|usermod|passwd|chpasswd|groupadd|gpasswd)\\b',
    reason: 'Accounts or credentials will change.',
  },
];

export const SAFE_COMMAND_PATTERNS: RegExp[] = [
  /^\s*(sudo\s+)?(ls|dir|pwd|whoami|id|hostname|uname|uptime|date|cal|which|type|command|file|stat|readlink|realpath|basename|dirname|echo|printf|true|false|test|env|printenv|nproc|arch|getconf|lscpu|lsblk|lsusb|lspci|free|df|du|mount|findmnt|vmstat|iostat|mpstat|sar|top\s+-b|ps|pgrep|pidof|ss|netstat|lsof|dmesg|journalctl|last|lastlog|w|who|users|groups|getent|dig|nslookup|host|ping|traceroute|tracepath|ip|ifconfig|route|arp|nc\s+-z|curl\s+(-I|--head)|wget\s+--spider|sha256sum|sha1sum|md5sum|cksum|wc|sort|uniq|cut|tr|column|jq|yq|diff|cmp|comm|strings|head|tail|less|more|cat|tac|nl|grep|egrep|fgrep|zgrep|awk|gawk|sed\s+-n|find|tree|xxd|od|hexdump)\b/,
  /^\s*(sudo\s+)?systemctl\s+(status|is-active|is-enabled|is-failed|list-units|list-unit-files|show|cat|help)\b/,
  /^\s*(sudo\s+)?service\s+\S+\s+status\b/,
  /^\s*(sudo\s+)?docker\s+(ps|images|logs|inspect|stats|version|info|history|top)\b/,
  /^\s*(sudo\s+)?podman\s+(ps|images|logs|inspect|stats|version|info)\b/,
  /^\s*(sudo\s+)?kubectl\s+(get|describe|logs|top|explain|version|api-resources)\b/,
  /^\s*(sudo\s+)?(mysql|mariadb|psql)\b[^\n]*(^|[\s"'-])(select|show|describe|explain)\b/i,
  /^\s*(sudo\s+)?journalctl\b/,
  /^\s*(sudo\s+)?find\b(?![\s\S]*\s(-delete|-exec|-execdir|-ok|-okdir|-fprint|-fls)\b)/,
  /^\s*(sudo\s+)?(smartctl\s+-[aA]|nvme\s+list)\b/,
];

export const CONFIG_TEMPLATE = `# opsh configuration. Environment variables are used for API keys only.
# This file is merged with ./opsh.yaml from the current directory (project wins).

llm:
  # Select the default model id. /model <id> in the TUI switches at runtime
  # and persists the selection under ~/.local/share/opsh/state.json.
  active: ""
  # Add known-provider and custom/local models here. API keys are NEVER stored
  # in this file; apiKeyEnv names an environment variable instead.
  models: []
  #  - id: claude
  #    provider: anthropic
  #    model: <model-name>
  #    apiKeyEnv: OPSH_ANTHROPIC_API_KEY
  #  - id: openai
  #    provider: openai
  #    model: <model-name>
  #    apiKeyEnv: OPSH_OPENAI_API_KEY
  #  - id: deepseek
  #    provider: openai-compatible
  #    preset: deepseek               # fills baseURL and apiKeyEnv
  #    model: deepseek-chat
  #  - id: gpt5
  #    provider: openai-responses
  #    model: gpt-5
  #    apiKeyEnv: OPENAI_API_KEY
  #  - id: gemini
  #    provider: gemini
  #    model: gemini-2.5-pro
  #    apiKeyEnv: GEMINI_API_KEY
  #  - id: local
  #    provider: openai-compatible
  #    model: <served-model-name>
  #    baseURL: http://127.0.0.1:11434/v1
  #    apiKeyEnv: OPSH_LOCAL_API_KEY   # omit for servers with no auth
  #    streamUsage: false
  #    inputCostPerMTok: 0
  #    outputCostPerMTok: 0
  maxTokens: 4096
  maxTokensPerTask: 200000
  maxCostUsd: 2
  # Set these to your provider's current per-million-token prices for cost accounting.
  inputCostPerMTok: 3
  outputCostPerMTok: 15
  # Optional cache prices; omitted values fall back to the input rate.
  # cacheReadCostPerMTok: 0.3
  # cacheWriteCostPerMTok: 3.75
  temperature: 0
  requestTimeoutMs: 120000
  maxRetries: 2
  retryBaseDelayMs: 500
  promptCaching: true

app:
  connectMode: lazy          # eager at startup | lazy on first task
  concurrency: 10
  confirmThreshold: 1        # >1 host requires confirmation
  commandTimeoutMs: 60000
  maxToolIterations: 25
  maxOutputBytes: 16384
  failFast: false
  reconnect:
    enabled: true
    initialDelayMs: 1000
    maxDelayMs: 30000
    maxAttempts: 8

ssh:
  # strict refuses unknown keys and changed keys. accept-new trusts a first-seen key.
  hostKeyPolicy: strict
  knownHostsFile: ~/.ssh/known_hosts
  keepaliveIntervalMs: 15000
  keepaliveCountMax: 3
  connectTimeoutMs: 15000

approval:
  profile: balanced          # balanced | strict | read-only | trusted | yolo
  autoApproveReadOnly: true
  confirmMultiHost: true
  planFirst: true

audit:
  enabled: true
  path: ~/.local/share/opsh/audit.jsonl

ui:
  color: true
  terminalTitle: true        # set the tab title to opsh · target while the TUI runs
  thinking: false            # show model reasoning in the transcript
`;

export const HOSTS_TEMPLATE = `# opsh hosts. Passwords and passphrases are NEVER stored here.
# Auth types: agent, key, password, keyboard-interactive.
# Password auth prompts at connection time; the password stays in memory only.
version: 1
hosts: []
# Example:
# hosts:
#   - name: web-01
#     address: 10.20.0.11
#     port: 22
#     user: deploy
#     auth:
#       type: key
#       keyPath: ~/.ssh/id_ed25519
#     tags: [web, prod]
#     group: eu-west
#     # proxyJump: bastion
`;
