import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { resolveTargetProfile } from '../../../src/core/profile.js';
import {
  classifyReadPath,
  classifyWritePath,
  findSensitiveReadPath,
} from '../../../src/safety/paths.js';
import { whyNotReadOnly } from '../../../src/safety/readOnly.js';
import { RiskClassifier } from '../../../src/safety/risk.js';

const classifier = new RiskClassifier(DEFAULT_RISK_RULES);
const linux = resolveTargetProfile({ platform: 'linux' });
const darwin = resolveTargetProfile({ platform: 'darwin' });
const windows = resolveTargetProfile({ platform: 'windows' });
const ios = resolveTargetProfile({ platform: 'ios' });
const junos = resolveTargetProfile({ platform: 'junos' });
const generic = resolveTargetProfile({ platform: 'generic', commandAllowlist: ['show version'] });

describe('platform-aware read-only proof', () => {
  it('rejects Linux-only commands on macOS', () => {
    expect(whyNotReadOnly('systemctl status nginx', 'linux')).toBeUndefined();
    expect(whyNotReadOnly('systemctl status nginx', 'darwin')).toContain('Not recognized');
    expect(whyNotReadOnly('apt list --installed', 'darwin')).toContain('Not recognized');
  });

  it('adds macOS read-only commands without changing Linux', () => {
    expect(whyNotReadOnly('sw_vers', 'darwin')).toBeUndefined();
    expect(whyNotReadOnly('diskutil list', 'darwin')).toBeUndefined();
    expect(whyNotReadOnly('pkgutil --pkgs', 'darwin')).toBeUndefined();
    expect(whyNotReadOnly('sw_vers', 'linux')).toContain('Not recognized');
  });

  it('keeps the POSIX allowlist for Linux and FreeBSD', () => {
    expect(whyNotReadOnly('df -h', 'freebsd')).toBeUndefined();
    expect(whyNotReadOnly('ps aux', 'freebsd')).toBeUndefined();
  });

  it('proves ESXi esxcli reads and refuses writes', () => {
    expect(whyNotReadOnly('esxcli network ip interface list', 'esxi')).toBeUndefined();
    expect(classifier.classify('esxcli system settings advanced set -o /X -i 1', resolveTargetProfile({ platform: 'esxi' })).level).not.toBe('read-only');
    expect(whyNotReadOnly('vim-cmd vmsvc/getallvms', 'esxi')).toBeUndefined();
    expect(whyNotReadOnly('vim-cmd vmsvc/power.off 1', 'esxi')).not.toBeUndefined();
  });
});

describe('platform-aware path sensitivity', () => {
  it('adds BSD account databases and /private paths', () => {
    expect(classifyReadPath('/etc/master.passwd', 'darwin')).toBe('sensitive');
    expect(classifyReadPath('/private/etc/master.passwd', 'darwin')).toBe('sensitive');
    expect(classifyReadPath('/private/etc/ssh/ssh_host_ed25519_key', 'darwin')).toBe('sensitive');
    expect(classifyReadPath('/etc/master.passwd', 'linux')).toBe('normal');
  });

  it('detects Windows account databases, keys, and credentials', () => {
    expect(classifyReadPath('C:\\Windows\\System32\\config\\SAM', 'windows')).toBe('sensitive');
    expect(classifyReadPath('C:\\Windows\\System32\\config\\SECURITY', 'windows')).toBe('sensitive');
    expect(findSensitiveReadPath('Get-Content C:\\Users\\bob\\.ssh\\id_rsa', 'windows')).toBe(
      'C:/Users/bob/.ssh/id_rsa',
    );
    expect(
      classifyWritePath('C:\\Windows\\System32\\drivers\\etc\\hosts', 'windows'),
    ).toBe('critical');
    expect(classifyWritePath('C:\\Users\\bob\\notes.txt', 'windows')).toBe('normal');
    expect(classifyWritePath('/private/etc/hosts', 'darwin')).toBe('critical');
    expect(classifyWritePath('/System/Library/CoreServices', 'darwin')).toBe('critical');
  });
});

describe('PowerShell and vendor classification', () => {
  it('proves simple read-only cmdlets only', () => {
    expect(classifier.classify('Get-ChildItem C:\\', windows)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('Get-Service -Name sshd', windows)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('Get-Content C:\\app\\config.txt', windows)).toMatchObject({ level: 'read-only' });
  });

  it('asks for writes, pipelines, subexpressions, and unknown cmdlets', () => {
    expect(classifier.classify('Set-Content C:\\x.txt hello', windows).level).toBe('modifying');
    expect(classifier.classify('Remove-Item C:\\x.txt', windows).level).toBe('destructive');
    expect(classifier.classify('Get-ChildItem C:\\ | Remove-Item', windows).level).not.toBe('read-only');
    expect(classifier.classify('& { Get-Date }', windows).level).not.toBe('read-only');
    expect(classifier.classify('Invoke-WebRequest https://example.com', windows).level).not.toBe('read-only');
  });

  it('does not treat cmdlet names in arguments as executed cmdlets', () => {
    expect(classifier.classify('Get-Help Remove-Item', windows)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('Get-Command Remove-Item', windows)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('Get-Help Update-Help', windows)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('Get-Content C:\\Update-Plan.txt', windows)).toMatchObject({
      level: 'read-only',
    });
    // An unparseable line still keeps the stronger label when it names a
    // destructive cmdlet.
    expect(classifier.classify('Remove-Item C:\\x.txt; Get-Date', windows).level).toBe('destructive');
  });

  it('fails closed for cmd.exe', () => {
    expect(classifier.classify('dir C:\\', resolveTargetProfile({ platform: 'windows', shell: 'cmd' }))).toMatchObject({
      level: 'modifying',
      ruleId: 'unsupported-shell',
    });
  });

  it('checks PowerShell network destinations against egress', () => {
    const egress = new RiskClassifier(DEFAULT_RISK_RULES, {
      policy: 'inventory',
      allowlist: [],
      inventory: ['10.0.0.10'],
    });
    expect(egress.classify('Test-NetConnection localhost', windows).level).toBe('read-only');
    expect(egress.classify('Test-NetConnection 10.0.0.10', windows).level).toBe('read-only');
    const external = egress.classify('Test-NetConnection example.com', windows);
    expect(external.level).toBe('modifying');
    expect(external.ruleId).toBe('egress');
  });

  it('does not treat local cmdlet names as network destinations', () => {
    const egress = new RiskClassifier(DEFAULT_RISK_RULES, {
      policy: 'inventory',
      allowlist: [],
      inventory: ['10.0.0.10'],
    });
    for (const command of [
      'Get-Service -Name sshd',
      'Get-Service sshd',
      'Get-Process -Name powershell',
      'Get-CimInstance -ClassName Win32_OperatingSystem',
      'Get-EventLog -LogName System',
      'Get-WinEvent -LogName System -MaxEvents 10',
    ]) {
      expect(egress.classify(command, windows), command).toMatchObject({ level: 'read-only' });
    }
    expect(egress.classify('Get-Service -ComputerName 10.0.0.10', windows).level).toBe('read-only');
    expect(egress.classify('Get-Service -ComputerName dc.example.com', windows).ruleId).toBe('egress');
    expect(egress.classify('Resolve-DnsName example.com', windows).ruleId).toBe('egress');
  });

  it('proves IOS show commands and refuses configuration', () => {
    expect(classifier.classify('show version', ios)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('show ip interface brief', ios)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('reload', ios).level).toBe('destructive');
    expect(classifier.classify('configure terminal', ios).level).toBe('destructive');
    expect(classifier.classify('show running-config', ios).level).toBe('modifying');
    expect(classifier.classify('show run', ios).level).toBe('modifying');
    expect(classifier.classify('show tech-support', ios).level).toBe('modifying');
    expect(classifier.classify('show version | include IOS', ios).level).toBe('read-only');
    expect(classifier.classify('show version | redirect flash:out', ios).level).toBe('modifying');
    expect(classifier.classify('show version; reload', ios).level).toBe('modifying');
  });

  it('proves Junos show commands and refuses commit', () => {
    expect(classifier.classify('show version', junos)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('commit', junos).level).toBe('destructive');
    expect(classifier.classify('set system host-name x', junos).level).toBe('destructive');
    expect(classifier.classify('show configuration', junos).level).toBe('modifying');
    expect(classifier.classify('show | compare', junos).level).toBe('modifying');
    expect(classifier.classify('monitor traffic interface ge-0/0/0', junos).level).toBe('modifying');
    expect(classifier.classify('show version | match Junos', junos).level).toBe('read-only');
    expect(classifier.classify('show version | save out.txt', junos).level).toBe('modifying');
  });

  it('uses the generic profile allowlist', () => {
    expect(classifier.classify('show version', generic)).toMatchObject({ level: 'read-only' });
    expect(classifier.classify('show running-config', generic).level).toBe('modifying');
  });

  it('leaves Linux classification unchanged', () => {
    expect(classifier.classify('df -h', linux).level).toBe('read-only');
    expect(classifier.classify('systemctl status nginx', linux).level).toBe('read-only');
    expect(classifier.classify('frobnicate --now', linux).level).toBe('modifying');
  });
});
