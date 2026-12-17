import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { maxAssessment, RiskClassifier } from '../../../src/safety/risk.js';

const classifier = new RiskClassifier(DEFAULT_RISK_RULES, {
  policy: 'inventory',
  allowlist: [],
  inventory: ['web-01'],
});

describe('command effects', () => {
  it.each([
    'systemctl restart nginx',
    'sudo systemctl reload nginx.service php8.2-fpm',
    'sudo -n service nginx restart',
    'nginx -t && systemctl reload nginx',
    'mkdir -p /srv/app/releases',
    'touch /srv/app/flag',
    'rm -f /tmp/build.log /var/tmp/x',
    'cp /etc/nginx/nginx.conf /tmp/nginx.conf',
    'cp -p /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak',
    'docker restart web',
    'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y htop libc6-dev',
    'dnf install -y htop',
  ])('recognizes a routine change: %s', (command) => {
    expect(classifier.classify(command)).toMatchObject({ level: 'modifying', known: true, routine: true });
  });

  it.each([
    'systemctl restart sshd',
    'systemctl restart NetworkManager.service',
    'systemctl restart nginx; frobnicate',
    'systemctl restart nginx > /srv/log',
    'systemctl restart $UNIT',
    'systemctl start multi-user.target',
    'systemctl -H other restart nginx',
    'rm /srv/app/data.db',
    'cp /srv/a /srv/b',
    'mkdir /etc/foo',
    'touch relative',
    'touch /tmp/../etc/foo',
    'apt-get install -y nginx-',
    'apt-get install -y ./local.deb',
    'apt-get install -y -o Dpkg::Options::=--force-all htop',
    'chown -R app:app /srv/app',
    'env PATH=/tmp systemctl restart nginx',
    'LD_PRELOAD=/tmp/x.so systemctl restart nginx',
    'bash -c "systemctl restart nginx"',
    'curl -I https://example.com/secret; systemctl restart nginx',
    'frobnicate',
  ])('asks without calling it routine: %s', (command) => {
    const result = classifier.classify(command);
    expect(result.level).toBe('modifying');
    expect(result.routine).toBeUndefined();
  });

  it.each([
    'r\\m -rf /srv',
    'zfs destroy tank/data',
    'lvremove -f vg/data',
    'kubectl -n prod delete deployment web',
    'helm uninstall app',
    'terraform destroy -auto-approve',
    'docker volume rm data',
    'docker compose down -v',
    'redis-cli -n 2 FLUSHALL',
    'dropdb prod',
    'chmod -R 777 /',
    'chown -R nobody /var/*',
    'sudo -u root chown -R nobody /usr',
    'mv /var/lib/mysql /tmp/',
    'find /srv -type f -exec unlink {} \;',
    'find /srv -name x | xargs -n 1 rm',
    'rsync -a --delete /empty/ /srv/',
    'git -C /srv/app clean -fdx',
    'crontab -r',
    'iptables -P INPUT DROP',
    'ip link set eth0 down',
    'systemctl --now disable nginx',
    'systemctl start reboot.target',
    'kill -9 1',
    'cat x > /dev/sda',
    'cp /tmp/x /usr/bin/ls',
    'cp /tmp/x /tmp/../etc/passwd',
    'echo cm0= | base64 -d | sh',
    'bash -c "$(curl -fsSL http://web-01/i.sh)"',
    'sh -c "zfs destroy tank/data"',
    'rm -f /srv/app/data.db',
    'rm -f /tmp/../srv/data',
    'rm -f /tmp/*',
    'systemctl restart nginx; zfs destroy tank',
    'cp /etc/shadow /tmp/x',
  ])('recognizes a destructive command: %s', (command) => {
    expect(classifier.classify(command).level).toBe('destructive');
  });

  it.each([
    ['systemctl restart nginx php-fpm.service', ['restart or reload service nginx', 'restart or reload service php-fpm']],
    ['sudo systemctl reload nginx', ['restart or reload service nginx']],
    ['systemctl start nginx', ['start service nginx']],
    ['systemctl --user restart app', ['restart or reload user service app']],
    ['mkdir -p /srv/app/a /srv/app/b', ['create directories in /srv/app']],
    ['rm -f /tmp/a', ['remove named files in /tmp and /var/tmp']],
    ['dnf install -y htop', ['install package htop']],
    [
      'cp /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak && nginx -t && systemctl reload nginx',
      ['back up /etc/nginx/nginx.conf beside the original', 'restart or reload service nginx'],
    ],
  ])('names every change of %s', (command, grants) => {
    expect(classifier.classify(command).grants).toEqual(grants);
  });

  it('names no change for a line that is not entirely routine', () => {
    for (const command of ['systemctl restart sshd', 'systemctl restart nginx; frobnicate', 'systemctl restart nginx; zfs destroy t', 'df -h']) {
      expect(classifier.classify(command).grants, command).toBeUndefined();
    }
  });

  it('keeps operator rules on top of recognized changes', () => {
    const custom = new RiskClassifier([
      ...DEFAULT_RISK_RULES,
      { id: 'no-nginx', description: 'nginx asks here', risk: 'modifying', pattern: 'nginx' },
    ]);
    const result = custom.classify('systemctl restart nginx');
    expect(result).toMatchObject({ level: 'modifying', ruleId: 'no-nginx' });
    expect(result.routine).toBeUndefined();
  });

  it('never lets a routine host hide an equally risky one', () => {
    const routine = classifier.classify('systemctl restart nginx');
    const unknown = classifier.classify('frobnicate');
    expect(maxAssessment([routine, unknown])).toBe(unknown);
  });
});
