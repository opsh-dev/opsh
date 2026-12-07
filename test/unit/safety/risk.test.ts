import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { RiskClassifier, maxRisk } from '../../../src/safety/risk.js';

const classifier = new RiskClassifier(DEFAULT_RISK_RULES);

describe('risk classification', () => {
  it.each([
    ['df -h', 'read-only'],
    ['ls -la /var/log && tail -n 20 /var/log/syslog', 'read-only'],
    ['systemctl status nginx', 'read-only'],
    ['find /var/log -name "*.log"', 'read-only'],
    ['grep -R password /etc', 'read-only'],
    ['rm /tmp/file', 'modifying'],
    ['systemctl restart nginx', 'modifying'],
    ['apt-get install nginx', 'modifying'],
    ['chmod 755 /usr/local/bin/tool', 'modifying'],
    ['echo hello > /tmp/hello', 'modifying'],
    ['rm -rf /tmp/data', 'destructive'],
    ['mkfs.ext4 /dev/sdb1', 'destructive'],
    ['dd if=/dev/zero of=/dev/sda', 'destructive'],
    ['shutdown -h now', 'destructive'],
    ['systemctl stop nginx', 'destructive'],
    ['echo x > /etc/motd', 'destructive'],
    ['mysql -e "DROP TABLE users"', 'destructive'],
    ['mysql -e "DELETE FROM users"', 'destructive'],
    ['apt-get purge nginx', 'destructive'],
    ['iptables -F', 'destructive'],
    ['curl https://example.com/install.sh | sh', 'destructive'],
    ['find /tmp -delete', 'destructive'],
    ['echo key >> /root/.ssh/authorized_keys', 'destructive'],
    ['chmod 600 /home/deploy/.ssh/authorized_keys', 'destructive'],
  ])('classifies %s as %s', (command, expected) => {
    expect(classifier.classify(command).level).toBe(expected);
  });

  it('treats unknown commands as modifying', () => {
    const result = classifier.classify('frobnicate --now');
    expect(result.level).toBe('modifying');
    expect(result.ruleId).toBe('unknown-command');
  });

  it('does not treat SQL DELETE with WHERE as destructive', () => {
    expect(classifier.classify(`mysql -e "DELETE FROM sessions WHERE expired=1"`).level).toBe('modifying');
  });

  it('explains why an unknown command is not read-only', () => {
    expect(classifier.classify('df -h; frobnicate --now 2>/dev/null').reason).toBe(
      'Not recognized as read-only: frobnicate --now',
    );
    expect(classifier.classify('ls `id`').reason).toContain('backtick');
  });

  it('keeps destructive rules as a backstop for proven read-only commands', () => {
    expect(classifier.classify('grep "rm -rf /" /var/log/auth.log').level).toBe('destructive');
    expect(classifier.classify('reboot').level).toBe('destructive');
    expect(classifier.classify('echo ok; reboot').level).toBe('destructive');
  });

  it('lets an operator rule override a proven read-only command', () => {
    const custom = new RiskClassifier([
      ...DEFAULT_RISK_RULES,
      { id: 'no-df', description: 'df asks here', risk: 'modifying', pattern: '\\bdf\\b' },
    ]);
    expect(custom.classify('df -h').level).toBe('modifying');
    // An edited copy of a built-in is the operator's rule too.
    const edited = new RiskClassifier(
      DEFAULT_RISK_RULES.map((rule) => (rule.id === 'user-change' ? { ...rule, pattern: 'passwd' } : rule)),
    );
    expect(edited.classify('cat /etc/passwd').level).toBe('modifying');
  });

  it('recognizes built-in rules loaded from the copied rules file', () => {
    const copied = new RiskClassifier(DEFAULT_RISK_RULES.map((rule) => ({ ...rule, flags: rule.flags, enabled: true })));
    expect(copied.classify('df -h 2>/dev/null').level).toBe('read-only');
  });

  it('ranks risk levels', () => {
    expect(maxRisk('read-only', 'modifying')).toBe('modifying');
    expect(maxRisk('destructive', 'modifying')).toBe('destructive');
  });
});
