import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { RiskClassifier, maxRisk, splitShellSegments } from '../../../src/safety/risk.js';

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

  it('splits shell segments conservatively', () => {
    expect(splitShellSegments('df -h && echo ok; uptime')).toEqual(['df -h', 'echo ok', 'uptime']);
    expect(splitShellSegments(`grep 'a && b' /tmp/x`)).toEqual([`grep 'a && b' /tmp/x`]);
  });

  it('ranks risk levels', () => {
    expect(maxRisk('read-only', 'modifying')).toBe('modifying');
    expect(maxRisk('destructive', 'modifying')).toBe('destructive');
  });
});
