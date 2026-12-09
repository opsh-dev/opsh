import type { EgressOptions } from './egress.js';
import { isAllowedEgress, normalizeEgressHost } from './egress.js';
import type { RiskAssessment } from './risk.js';

/**
 * A deliberately small PowerShell proof. opsh does not parse PowerShell; it
 * accepts one simple, known read-only cmdlet with no separators, pipelines,
 * script blocks, subexpressions, redirection, or write parameters. Everything
 * else asks. The alternative — treating PowerShell as POSIX sh — is unsafe.
 */

const DESTRUCTIVE =
  /\b(Restart-Computer|Stop-Computer|shutdown(?:\.exe)?|Restart-Service|Stop-Service|Stop-Process|Remove-Item|Remove-ItemProperty|Remove-CimInstance|Remove-WmiObject|Clear-Content|Clear-Disk|Clear-Partition|Format-Volume|Initialize-Disk|Remove-Partition|Remove-Volume|Set-ExecutionPolicy|Disable-PSRemoting|New-LocalUser|Remove-LocalUser|Add-LocalGroupMember|Remove-LocalGroupMember|taskkill|diskpart|bcdedit|reg\s+delete)\b/i;

const MODIFYING =
  /\b(Set-Item|Set-Content|Add-Content|Clear-Item|Clear-ItemProperty|New-Item|New-ItemProperty|Move-Item|Copy-Item|Rename-Item|Set-Service|New-Service|Start-Service|Start-Process|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|Enable-PSRemoting|Enable-|Disable-|Register-|Unregister-|Install-|Uninstall-|Update-|Import-|Export-|Out-File|Tee-Object|Add-Type|New-Object|Invoke-Command|Invoke-Expression)\b/i;

/** Cmdlets whose arguments may name a network destination. */
const NETWORK_CMDLETS = new Set([
  'test-connection',
  'test-netconnection',
  'resolve-dnsname',
  'get-service',
  'get-process',
  'get-ciminstance',
  'get-wmiobject',
  'get-eventlog',
  'get-winevent',
  'get-smbshare',
  'get-smbsession',
  'get-computerinfo',
]);

const COMMON_HOST_PARAMETERS = new Set([
  '-computername',
  '-targetname',
  '-hostname',
  '-server',
  '-cimsession',
  '-session',
]);

const DNS_HOST_PARAMETERS = new Set(['-name', '-server', '-dnsserver', '-computername']);

const WRITE_PARAMETERS = new Set([
  '-outfile',
  '-destination',
  '-filepath',
  '-value',
  '-scriptblock',
  '-command',
  '-argumentlist',
]);

const ONLINE_PARAMETERS = new Set(['-online']);

const READ_ONLY_CMDLETS = new Set(
  [
    'Get-ChildItem',
    'Get-Content',
    'Get-Item',
    'Get-ItemProperty',
    'Get-Process',
    'Get-Service',
    'Get-ComputerInfo',
    'Get-CimInstance',
    'Get-WmiObject',
    'Get-EventLog',
    'Get-WinEvent',
    'Get-Date',
    'Get-Location',
    'Get-PSDrive',
    'Get-Volume',
    'Get-Disk',
    'Get-Partition',
    'Get-NetAdapter',
    'Get-NetIPAddress',
    'Get-NetIPConfiguration',
    'Get-NetRoute',
    'Get-NetTCPConnection',
    'Get-NetUDPEndpoint',
    'Get-DnsClientServerAddress',
    'Get-DnsClientCache',
    'Get-SmbShare',
    'Get-SmbSession',
    'Get-LocalUser',
    'Get-LocalGroup',
    'Get-LocalGroupMember',
    'Get-Acl',
    'Get-FileHash',
    'Get-Command',
    'Get-Help',
    'Get-Module',
    'Get-Host',
    'Get-Culture',
    'Get-TimeZone',
    'Get-ExecutionPolicy',
    'Test-Path',
    'Test-Connection',
    'Test-NetConnection',
    'Resolve-DnsName',
    'Select-String',
    'Measure-Object',
    'Sort-Object',
    'Format-Table',
    'Format-List',
    'Format-Wide',
    'Out-String',
    'Write-Output',
  ].map((name) => name.toLowerCase()),
);

const ALIASES: Record<string, string> = {
  gci: 'get-childitem',
  gc: 'get-content',
  cat: 'get-content',
  type: 'get-content',
  ls: 'get-childitem',
  dir: 'get-childitem',
  gi: 'get-item',
  gp: 'get-itemproperty',
  gsv: 'get-service',
  gps: 'get-process',
  gl: 'get-location',
  gm: 'get-module',
  gcm: 'get-command',
  gh: 'get-help',
  gdr: 'get-psdrive',
  sls: 'select-string',
  measure: 'measure-object',
  sort: 'sort-object',
  ft: 'format-table',
  fl: 'format-list',
  fw: 'format-wide',
};

function unproven(reason: string): RiskAssessment {
  return {
    level: 'modifying',
    description: 'Unrecognized PowerShell command (treated as modifying)',
    ruleId: 'unknown-powershell',
    known: false,
    reason,
  };
}

function knownRisk(token: string): RiskAssessment | undefined {
  if (DESTRUCTIVE.test(token)) {
    return {
      level: 'destructive',
      description: 'Destructive PowerShell command',
      ruleId: 'powershell-destructive',
      known: true,
      reason: 'This PowerShell command stops, removes, formats, or rewrites system state.',
    };
  }
  if (MODIFYING.test(token)) {
    return {
      level: 'modifying',
      description: 'Modifying PowerShell command',
      ruleId: 'powershell-modifying',
      known: true,
      reason: 'This PowerShell command writes or changes state.',
    };
  }
  return undefined;
}

function tokenize(source: string): string[] | undefined {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < source.length; index++) {
    const ch = source[index]!;
    if (quote) {
      if (ch === quote) {
        quote = undefined;
        continue;
      }
      if (quote === '"' && ch === '`') {
        current += source[++index] ?? '';
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    // Separators, pipelines, redirection, subexpressions, script blocks, and
    // type expressions are outside the proof. Ask instead of guessing.
    if (/[;|&<>`(){}\[\]\r\n]/.test(ch)) return undefined;
    current += ch;
  }
  if (quote) return undefined;
  if (current) tokens.push(current);
  return tokens;
}

function canonical(name: string): string {
  const bare = name.split('\\').pop()!.toLowerCase();
  return ALIASES[bare] ?? bare;
}

const NON_HOST_VALUE_PARAMETERS = new Set([
  '-port',
  '-count',
  '-timeoutseconds',
  '-buffersize',
  '-delay',
  '-maxhops',
  '-hops',
  '-ttl',
  '-type',
  '-class',
  '-informationlevel',
  '-commontcpport',
  '-dnsname',
  '-recordtype',
]);

/**
 * Cmdlets whose first bare operand is a destination. For every other cmdlet a
 * bare token is a local name (service, process, log, CIM class), not a host, so
 * only an explicit host parameter may mark network egress.
 */
const POSITIONAL_HOST_CMDLETS = new Set(['test-connection', 'test-netconnection', 'resolve-dnsname']);

function parameterName(token: string): string {
  return token.split('=', 1)[0]!.toLowerCase();
}

function egressHosts(tokens: string[], cmdlet: string): string[] {
  const hostParameters = cmdlet === 'resolve-dnsname' ? DNS_HOST_PARAMETERS : COMMON_HOST_PARAMETERS;
  const hosts: string[] = [];
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index]!;
    const equals = token.indexOf('=');
    const lower = (equals >= 0 ? token.slice(0, equals) : token).toLowerCase();
    if (hostParameters.has(lower)) {
      if (equals >= 0) {
        hosts.push(token.slice(equals + 1));
      } else {
        const value = tokens[index + 1];
        if (value !== undefined && !value.startsWith('-')) {
          hosts.push(value);
          index++;
        }
      }
      continue;
    }
    if (NON_HOST_VALUE_PARAMETERS.has(lower)) {
      if (equals < 0) index++;
      continue;
    }
    if (!POSITIONAL_HOST_CMDLETS.has(cmdlet)) continue;
    if (!token.startsWith('-') && !/^\d+$/.test(token)) hosts.push(token);
  }
  return hosts;
}

export function classifyPowerShell(
  source: string,
  egress?: EgressOptions,
): RiskAssessment {
  const normalized = source.trim();
  if (!normalized) {
    return { level: 'read-only', description: 'Empty command', ruleId: 'empty', known: true };
  }
  const tokens = tokenize(normalized);
  if (!tokens || tokens.length === 0) {
    // The command is outside the simple proof. If the whole line still names a
    // destructive/modifying cmdlet, keep the stronger label for the approval.
    return knownRisk(normalized) ?? unproven('PowerShell syntax that opsh cannot analyze');
  }
  const first = tokens[0]!;
  // Only the command token decides the cmdlet risk. Arguments such as
  // `Get-Help Remove-Item` are descriptions, not executed cmdlets.
  const tokenRisk = knownRisk(first);
  if (tokenRisk) return tokenRisk;
  const cmdlet = canonical(first);
  if (!READ_ONLY_CMDLETS.has(cmdlet)) {
    return unproven(`Not recognized as a read-only PowerShell cmdlet: ${first}`);
  }
  const writeParameter = tokens.find((token) => WRITE_PARAMETERS.has(parameterName(token)));
  if (writeParameter) {
    return unproven(`PowerShell parameter can write: ${writeParameter}`);
  }
  if (cmdlet === 'get-help' && tokens.some((token) => ONLINE_PARAMETERS.has(parameterName(token)))) {
    return unproven('Get-Help -Online opens a network destination');
  }
  const networkPath = tokens.find((token) => token.startsWith('\\\\') || token.startsWith('//'));
  if (networkPath) {
    return {
      level: 'modifying',
      description: `Network path ${networkPath} is outside the local target`,
      ruleId: 'egress',
      known: true,
      reason: 'UNC and network-share paths contact another host; they require approval.',
    };
  }
  if (NETWORK_CMDLETS.has(cmdlet) && egress && egress.policy !== 'any') {
    for (const destination of egressHosts(tokens, cmdlet)) {
      const host = normalizeEgressHost(destination);
      if (host && !isAllowedEgress(host, egress)) {
        return {
          level: 'modifying',
          description: `Network egress to ${host} is not in the inventory or safety.egressAllowlist`,
          ruleId: 'egress',
          known: true,
          reason: `This read-only cmdlet contacts ${host}, which is not in the host inventory or safety.egressAllowlist.`,
        };
      }
    }
  }
  return {
    level: 'read-only',
    description: 'Read-only PowerShell command',
    ruleId: 'safe-command',
    known: true,
  };
}
